(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  const MAX_SENTENCE_LENGTH = 420;
  const IDLE_DELAY_MS = 1200;
  const EMPTY_LIBRARY_DELAY_MS = 60000;
  const ERROR_RETRY_DELAY_MS = 30000;
  let running = false, timer = null, cyclePromise = null;
  let lastStatus = { state: "idle", bookId: null, processed: 0, claims: 0, error: null };

  function schedule(delay) {
    if (!running) return;
    clearTimeout(timer);
    timer = setTimeout(() => runCycle(), delay);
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
    return parts.filter(part => part.length >= 20 && part.length <= MAX_SENTENCE_LENGTH).slice(0, 200);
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

  async function processBook(book) {
    const chunk = await root.agentAwareness.readNextBookChunk(book.id);
    if (chunk.finished) return submitChunk(book.id, {
      cursor: chunk.cursor, next_cursor: chunk.cursor, finished: true,
      sentences_seen: 0, sentences_parsed: 0, propositions: []
    });
    const sentences = splitSentences(chunk.chunk), propositions = [];
    let parsedCount = 0;
    for (let index = 0; index < sentences.length; index += 1) {
      if (!running) return null;
      const sentence = sentences[index];
      try {
        const analysis = await root.semanticCore.analyzeKnowledgeSentence(sentence, {
          origin: "pre-entered-knowledge", speaker: "book",
          turnId: book.id + ":" + chunk.cursor + ":" + index,
          recordedAt: new Date().toISOString()
        });
        const relations = extractRelations(analysis, sentence, index);
        if (relations.length) { parsedCount += 1; propositions.push(...relations); }
      } catch (error) {
        console.warn("[Knowcraft book learning] Sentence skipped after semantic analysis failure:", error);
      }
    }
    const saved = await submitChunk(book.id, {
      cursor: chunk.cursor, next_cursor: chunk.next_cursor, finished: false,
      sentences_seen: sentences.length, sentences_parsed: parsedCount,
      propositions: propositions.slice(0, 64)
    });
    return { ...saved, sentences_seen: sentences.length, sentences_parsed: parsedCount };
  }

  async function runCycle() {
    if (!running || cyclePromise) return;
    cyclePromise = (async () => {
      try {
        if (!root.agentAwareness?.listLibraryBooks || !root.semanticCore?.analyzeKnowledgeSentence) {
          throw new Error("Автономное чтение ожидает загрузки semantic core и API библиотеки.");
        }
        const library = await root.agentAwareness.listLibraryBooks();
        const books = Array.isArray(library.books) ? library.books : [];
        const nextBook = books.find(book => book.status !== "completed");
        if (!nextBook) {
          lastStatus = { state: books.length ? "completed" : "empty", bookId: null,
            processed: books.length, claims: 0, error: null };
          window.dispatchEvent(new CustomEvent("knowcraft:book-learning-status", { detail: lastStatus }));
          schedule(EMPTY_LIBRARY_DELAY_MS);
          return;
        }
        lastStatus = { state: "reading", bookId: nextBook.id, processed: 0, claims: 0, error: null };
        window.dispatchEvent(new CustomEvent("knowcraft:book-learning-status", { detail: lastStatus }));
        const result = await processBook(nextBook);
        if (!result || !running) return;
        lastStatus = { state: result.finished ? "completed" : "reading",
          bookId: nextBook.id, processed: result.sentences_seen || 0,
          claims: result.claims_created || 0, error: null };
        window.dispatchEvent(new CustomEvent("knowcraft:book-learning-progress", {
          detail: { bookId: nextBook.id, result, status: lastStatus }
        }));
        window.dispatchEvent(new CustomEvent("knowcraft:assistant-knowledge-updated", {
          detail: { reason: "book-learning", bookId: nextBook.id }
        }));
        schedule(IDLE_DELAY_MS);
      } catch (error) {
        lastStatus = { ...lastStatus, state: "error", error: String(error?.message || error) };
        console.warn("[Knowcraft book learning] Reading cycle failed:", error);
        window.dispatchEvent(new CustomEvent("knowcraft:book-learning-status", { detail: lastStatus }));
        schedule(ERROR_RETRY_DELAY_MS);
      } finally { cyclePromise = null; }
    })();
    return cyclePromise;
  }

  function start() { if (running) return false; running = true; schedule(0); return true; }
  function stop() { running = false; clearTimeout(timer); timer = null; return true; }
  root.bookLearning = Object.freeze({ start, stop, getStatus: () => ({ ...lastStatus, running }) });
  start();
})();
