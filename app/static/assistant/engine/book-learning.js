(() => {
  "use strict";

  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  const MAX_SENTENCE_LENGTH = 420;
  const MAX_SENTENCES_PER_SLICE = 1;
  const SLICE_PAUSE_MS = 30000;
  const AUTO_START_DELAY_MS = 120000;
  const DIALOGUE_PAUSE_MS = 30000;
  const EMPTY_LIBRARY_DELAY_MS = 60000;
  const ERROR_RETRY_DELAY_MS = 30000;
  const WAIT_POLL_MS = 5000;

  let running = false;
  let timer = null;
  let autoStartTimer = 0;
  let cyclePromise = null;
  let dialoguePauseUntil = 0;
  let currentChunk = null;
  let currentBookId = null;
  let currentSentenceIndex = 0;
  let currentPropositions = [];
  let currentThoughts = [];
  let currentParsedCount = 0;
  let currentSentences = [];
  let currentChunkMeta = null;
  let currentChunkInFlight = false;
  let readingActivityId = null;
  let readingActivityBookId = null;
  let readingActivityPaused = false;

  let lastStatus = {
    state: "idle", bookId: null, processed: 0, claims: 0, error: null
  };

  function publishStatus(state, extra = {}) {
    lastStatus = { ...lastStatus, ...extra, state };
    window.dispatchEvent(new CustomEvent("knowcraft:book-learning-status", {
      detail: { ...lastStatus, running }
    }));
  }

  function schedule(delay) {
    if (!running) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (root.workScheduler?.schedule) root.workScheduler.schedule(() => runCycle());
      else runCycle();
    }, delay);
  }

  function splitSentences(value) {
    const text = String(value || "").replace(/\s+/gu, " ").trim();
    if (!text) return [];
    let parts;
    if (typeof Intl.Segmenter === "function") {
      parts = [...new Intl.Segmenter("ru", { granularity: "sentence" }).segment(text)]
        .map(item => item.segment.trim());
    } else {
      parts = text.split(/(?<=[.!?…])\s+(?=[А-ЯЁ«"—])/u).map(item => item.trim());
    }
    return parts.filter(part => part.length >= 20 && part.length <= MAX_SENTENCE_LENGTH)
      .slice(0, 200);
  }

  function extractRelations(analysis, sentence, sentenceIndex) {
    const message = analysis?.message, syntax = message?.syntax, meaning = message?.meaning;
    if (!message || !syntax || !meaning || !["parsed", "built"].includes(syntax.status)) return [];
    if ((syntax.unconsumedTokenIndexes || []).length) return [];
    if ((meaning.unresolved || []).length || (analysis.semanticAmbiguities || []).length) return [];
    if (message.interpretation?.speechAct !== "Statement") return [];
    return (Array.isArray(meaning.relations) ? meaning.relations : [])
      .filter(r => typeof r?.subject === "string" && r.subject.trim().length >= 2
        && typeof r?.predicate === "string" && r.predicate.trim().length >= 2
        && typeof r?.object === "string" && r.object.trim().length >= 2)
      .map(r => ({
        subject: r.subject.trim().slice(0, 180),
        predicate: r.predicate.trim().slice(0, 120),
        object: r.object.trim().slice(0, 180),
        excerpt: sentence.slice(0, MAX_SENTENCE_LENGTH),
        sentence_index: sentenceIndex,
        parser_version: String(analysis.version || "unknown")
      }));
  }

  function wait(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  function isPaused() {
    return document.visibilityState === "hidden" || Date.now() < dialoguePauseUntil;
  }

  async function waitUntilAvailable() {
    while (running && isPaused()) {
      publishStatus(document.visibilityState === "hidden" ? "paused-hidden" : "paused-dialogue");
      await wait(WAIT_POLL_MS);
    }
    return running;
  }

  function pauseForDialogue() {
    dialoguePauseUntil = Date.now() + DIALOGUE_PAUSE_MS;
    if (running && !cyclePromise) schedule(DIALOGUE_PAUSE_MS);
  }

  async function submitChunk(bookId, payload) {
    const response = await fetch("/api/assistant/library/books/" + encodeURIComponent(bookId) + "/analysis", {
      method: "POST", credentials: "same-origin",
      headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload)
    });
    if (!response.ok) {
      const detail = await response.json().catch(() => ({}));
      throw new Error(detail.detail || "Не удалось сохранить результат чтения книги.");
    }
    return response.json();
  }

  async function ensureReadingActivity(book, knownBooks = null) {
    if (readingActivityId && readingActivityBookId === book.id) {
      if (readingActivityPaused) await resumeReadingActivity("learning-loop-started");
      return readingActivityId;
    }
    if (readingActivityId) {
      const previousBook = Array.isArray(knownBooks)
        ? knownBooks.find(item => item.id === readingActivityBookId) : null;
      if (previousBook?.status === "completed") {
        await finishReadingActivity("book-marked-completed", {
          book_id: previousBook.id, title: previousBook.title || previousBook.filename || null
        });
      } else {
        await interruptReadingActivity("book-selection-changed");
      }
    }
    const [running, paused] = await Promise.all([
      root.agentAwareness.listActivities({ action_type: "book-reading", status: "running", limit: "50" }).catch(() => ({ activities: [] })),
      root.agentAwareness.listActivities({ action_type: "book-reading", status: "paused", limit: "50" }).catch(() => ({ activities: [] }))
    ]);
    const resumed = [...(running.activities || []), ...(paused.activities || [])].find(item => item.context?.book_id === book.id);
    const activity = resumed || await root.agentAwareness.startActivity({
      action_type: "book-reading", initiator: "assistant",
      goal: "Прочитать книгу «" + String(book.title || book.filename || book.id) + "», извлечь утверждения и осмыслить содержание.",
      context: { book_id: book.id, title: book.title || book.filename, reading_cursor: book.reading_cursor || 0 },
      provenance: { channel: "pre-entered-knowledge", source_type: "book", book_id: book.id, filename: book.filename || null }
    });
    readingActivityId = activity.id;
    readingActivityBookId = book.id;
    readingActivityPaused = Boolean(resumed && resumed.status === "paused");
    if (readingActivityPaused) await resumeReadingActivity("recovered-paused-activity");
    return readingActivityId;
  }
  function recordReadingEvent(eventType, payload = {}) {
    const activityId = readingActivityId;
    if (!activityId) return Promise.resolve(null);
    return root.agentAwareness.recordActivityEvent(activityId, eventType, payload)
      .catch(error => { console.warn("[Knowcraft book learning] Activity event was not saved:", error); return null; });
  }

  async function resumeReadingActivity(reason) {
    if (!readingActivityId || !readingActivityPaused) return readingActivityId;
    const activityId = readingActivityId;
    const persisted = await root.agentAwareness.recordActivityEvent(activityId, "resumed", {
      status: "running",
      event_id: "book-reading-resume:" + activityId,
      context: { resume_reason: reason, resumed_at: new Date().toISOString() }
    }).catch(error => {
      console.warn("[Knowcraft book learning] Activity resume event was not saved:", error);
      return null;
    });
    if (!persisted) throw new Error("Не удалось возобновить запись деятельности чтения.");
    readingActivityPaused = false;
    return readingActivityId;
  }

  async function finishReadingActivity(reason, result = {}) {
    const activityId = readingActivityId;
    if (!activityId) return null;
    const persisted = await recordReadingEvent("completed", {
      status: "completed",
      event_id: "book-reading-terminal:" + activityId,
      result: { ...result, completion_reason: reason },
      context: { completed_at: new Date().toISOString(), completion_reason: reason }
    });
    if (!persisted) throw new Error("Не удалось закрыть запись деятельности чтения.");
    if (readingActivityId === activityId) {
      readingActivityId = null;
      readingActivityBookId = null;
      readingActivityPaused = false;
    }
    return activityId;
  }

  async function interruptReadingActivity(reason) {
    const activityId = readingActivityId;
    if (!activityId) return null;
    const persisted = await recordReadingEvent("interrupted", {
      status: "interrupted",
      event_id: "book-reading-terminal:" + activityId,
      context: { reason, interrupted_at: new Date().toISOString() }
    });
    if (!persisted) throw new Error("Не удалось зафиксировать прерывание чтения.");
    if (readingActivityId === activityId) {
      readingActivityId = null;
      readingActivityBookId = null;
      readingActivityPaused = false;
    }
    return activityId;
  }

  function resetChunk() {
    currentChunk = null;
    currentBookId = null;
    currentSentenceIndex = 0;
    currentPropositions = [];
    currentThoughts = [];
    currentParsedCount = 0;
    currentSentences = [];
    currentChunkMeta = null;
    currentChunkInFlight = false;
  }

  async function processNextSlice() {
    if (!currentChunk || currentChunkInFlight) return null;
    currentChunkInFlight = true;
    try {
      const end = Math.min(
        currentSentenceIndex + MAX_SENTENCES_PER_SLICE,
        currentSentences.length
      );
      while (currentSentenceIndex < end) {
        if (!await waitUntilAvailable()) return null;
        await root.workScheduler?.yield?.();
        const index = currentSentenceIndex;
        const sentence = currentSentences[index];
        try {
          const analysis = await root.semanticCore.analyzeKnowledgeSentence(sentence, {
            origin: "pre-entered-knowledge", speaker: "book",
            turnId: currentBookId + ":" + currentChunkMeta.cursor + ":" + index,
            recordedAt: new Date().toISOString()
          });
          const relations = extractRelations(analysis, sentence, index);
          if (relations.length) {
            currentParsedCount += 1;
            currentPropositions.push(...relations);
          }
        } catch (error) {
          console.warn("[Knowcraft book learning] Sentence skipped after semantic analysis failure:", error);
        }
        currentSentenceIndex = index + 1;
      }

      if (currentSentenceIndex < currentSentences.length) {
        await recordReadingEvent("progress", { status: "running", progress: { cursor: currentChunkMeta.cursor,
          processed_sentences: currentSentenceIndex, total_sentences: currentSentences.length,
          extracted_claims: currentPropositions.length } });
        publishStatus("reading", {
          bookId: currentBookId,
          processed: currentSentenceIndex,
          claims: currentPropositions.length,
          error: null
        });
        await wait(SLICE_PAUSE_MS);
        return { pending: true };
      }

      if (!await waitUntilAvailable()) return null;
      if (root.thoughtProcess?.process) {
        let previousThoughts = [];
        try {
          previousThoughts = await root.thoughtProcess.loadBookMemory(currentBookId, 200);
        } catch (memoryError) {
          console.warn("[Knowcraft thought process] Previous thoughts are temporarily unavailable:", memoryError);
        }
        const reflection = await (root.thoughtProcess.processAsync || root.thoughtProcess.process)({
          claims: currentPropositions.slice(0, 24),
          previousThoughts,
          provenance: {
            channel: "pre-entered-knowledge", source_type: "book",
            book_id: currentBookId, chunk_index: currentChunkMeta.cursor,
            filename: currentChunk?.provenance?.filename || null
          }
        });
        currentThoughts = Array.isArray(reflection?.records) ? reflection.records : [];
      }
      const saved = await submitChunk(currentBookId, {
        cursor: currentChunkMeta.cursor,
        next_cursor: currentChunkMeta.next_cursor,
        finished: false,
        sentences_seen: currentSentences.length,
        sentences_parsed: currentParsedCount,
        propositions: currentPropositions.slice(0, 64),
        thoughts: currentThoughts.slice(0, 100),
        activity_id: readingActivityId
      });
      await recordReadingEvent("chunk-processed", { status: "running", progress: {
        cursor: currentChunkMeta.cursor, next_cursor: currentChunkMeta.next_cursor,
        sentences_seen: currentSentences.length, sentences_parsed: currentParsedCount,
        propositions: currentPropositions.length, thoughts: currentThoughts.length
      }, result: { claims_created: saved.claims_created || 0, claims_duplicate: saved.claims_duplicate || 0 } });
      const result = {
        ...saved,
        sentences_seen: currentSentences.length,
        sentences_parsed: currentParsedCount
      };
      resetChunk();
      return result;
    } finally {
      currentChunkInFlight = false;
    }
  }

  async function prepareChunk(book) {
    const chunk = await root.agentAwareness.readNextBookChunk(book.id);
    if (chunk.finished) {
      return submitChunk(book.id, { cursor: chunk.cursor, next_cursor: chunk.cursor, finished: true,
        activity_id: readingActivityId, sentences_seen: 0, sentences_parsed: 0, propositions: [] });
    }
    currentBookId = book.id;
    currentChunk = chunk;
    currentChunkMeta = { cursor: chunk.cursor, next_cursor: chunk.next_cursor };
    currentSentences = splitSentences(chunk.chunk);
    currentSentenceIndex = 0;
    currentPropositions = [];
    currentThoughts = [];
    currentParsedCount = 0;
    return null;
  }

  async function runCycle() {
    if (!running || cyclePromise) return;
    cyclePromise = (async () => {
      try {
        if (!await waitUntilAvailable()) return;
        if (!root.agentAwareness?.listLibraryBooks || !root.semanticCore?.analyzeKnowledgeSentence) {
          throw new Error("Автономное чтение ожидает загрузки semantic core и API библиотеки.");
        }
        if (!currentChunk) {
          const library = await root.agentAwareness.listLibraryBooks();
          const books = Array.isArray(library.books) ? library.books : [];
          const nextBook = books.find(book => book.status !== "completed");
          if (!nextBook) {
            const activeBook = books.find(book => book.id === readingActivityBookId);
            if (activeBook?.status === "completed") {
              await finishReadingActivity("book-marked-completed", {
                book_id: activeBook.id, title: activeBook.title || activeBook.filename || null
              });
            } else if (readingActivityId && !activeBook) {
              await interruptReadingActivity("book-no-longer-available");
            }
            publishStatus(books.length ? "completed" : "empty", {
              bookId: null, processed: books.length, claims: 0, error: null
            });
            schedule(EMPTY_LIBRARY_DELAY_MS);
            return;
          }
          publishStatus("reading", { bookId: nextBook.id, processed: 0, claims: 0, error: null });
          await ensureReadingActivity(nextBook, books);
          const completed = await prepareChunk(nextBook);
          if (completed) {
            await finishReadingActivity("reader-reported-finished", {
              book: completed.book, book_id: nextBook.id,
              claims_created: completed.claims_created || 0
            });
            publishStatus("completed", {
              bookId: nextBook.id, processed: 0,
              claims: completed.claims_created || 0, error: null
            });
            schedule(SLICE_PAUSE_MS);
            return;
          }
        }

        if (currentChunk && !readingActivityId && currentChunk.book) {
          await ensureReadingActivity(currentChunk.book);
        }
        if (!await waitUntilAvailable()) return;
        const result = await processNextSlice();
        if (!running || !result) return;
        if (result.pending) {
          schedule(0);
          return;
        }
        const processedBookId = currentBookId || lastStatus.bookId;
        if (result.finished) {
          await finishReadingActivity("analysis-api-reported-finished", {
            book_id: processedBookId,
            claims_created: result.claims_created || 0
          });
        }
        publishStatus(result.finished ? "completed" : "reading", {
          bookId: processedBookId,
          processed: result.sentences_seen || 0,
          claims: result.claims_created || 0,
          error: null
        });
        window.dispatchEvent(new CustomEvent("knowcraft:book-learning-progress", {
          detail: { bookId: lastStatus.bookId, result, status: { ...lastStatus } }
        }));
        window.dispatchEvent(new CustomEvent("knowcraft:assistant-knowledge-updated", {
          detail: { reason: "book-learning", bookId: lastStatus.bookId }
        }));
        schedule(SLICE_PAUSE_MS);
      } catch (error) {
        await recordReadingEvent("error", {
          status: readingActivityPaused ? "paused" : "running",
          error: String(error?.message || error),
          progress: { cursor: currentChunkMeta?.cursor ?? null }
        });
        publishStatus("error", { error: String(error?.message || error) });
        console.warn("[Knowcraft book learning] Reading cycle failed:", error);
        schedule(ERROR_RETRY_DELAY_MS);
      } finally {
        cyclePromise = null;
      }
    })();
    return cyclePromise;
  }

  function onVisibilityChange() {
    if (document.visibilityState === "visible" && running) schedule(0);
  }

  function start() {
    if (running) return false;
    running = true;
    if (readingActivityPaused) {
      resumeReadingActivity("learning-loop-started")
        .then(() => { if (running) schedule(0); })
        .catch(error => {
          running = false;
          publishStatus("error", { error: String(error?.message || error) });
          console.warn("[Knowcraft book learning] Could not resume activity:", error);
        });
    } else {
      schedule(0);
    }
    return true;
  }

  function stop() {
    running = false;
    if (autoStartTimer) clearTimeout(autoStartTimer);
    autoStartTimer = 0;
    if (readingActivityId && !readingActivityPaused) {
      readingActivityPaused = true;
      recordReadingEvent("paused", {
        status: "paused",
        context: { pause_reason: "learning-loop-stopped", paused_at: new Date().toISOString() }
      });
    }
    clearTimeout(timer);
    timer = null;
    publishStatus("stopped");
    return true;
  }

  window.addEventListener("knowcraft:assistant-corrected-message", pauseForDialogue);
  window.addEventListener("knowcraft:assistant-semantic-analysis", pauseForDialogue);
  document.addEventListener("visibilitychange", onVisibilityChange);

  root.bookLearning = Object.freeze({
    start,
    stop,
    getStatus: () => ({
      ...lastStatus,
      running,
      paused: isPaused(),
      currentSentence: currentSentenceIndex,
      totalSentences: currentSentences.length
    })
  });
  // Delayed autonomous reading: one sentence per low-priority slice.
  autoStartTimer = window.setTimeout(() => start(), AUTO_START_DELAY_MS);
})();
