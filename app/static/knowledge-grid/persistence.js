/* Knowcraft background grid — persistence adapter.
 * Sole owner of browser storage access for the background grid.
 * It stores strings only; graph and spider modules own their data schemas.
 */
(() => {
  "use strict";

  const KEYS = Object.freeze({
    graph: "knowcraft-graph-state",
    graphBackup: "knowcraft-graph-state-backup",
    spiders: "knowcraft-graph-spider-position"
  });

  function read(key) {
    try { return window.localStorage.getItem(key); }
    catch (_) { return null; }
  }

  function write(key, value) {
    try {
      window.localStorage.setItem(key, String(value));
      return true;
    } catch (_) {
      return false;
    }
  }

  function remove(key) {
    try {
      window.localStorage.removeItem(key);
      return true;
    } catch (_) {
      return false;
    }
  }

  window.KnowcraftGridPersistence = Object.freeze({
    keys: KEYS,
    read,
    write,
    remove
  });
})();
