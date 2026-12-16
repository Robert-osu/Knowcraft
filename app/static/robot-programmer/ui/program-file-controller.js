"use strict";

(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) {
    root.RobotProgrammerCore = root.RobotProgrammerCore || {};
    root.RobotProgrammerCore.ProgramFileController = api;
  }
})(typeof window !== "undefined" ? window : globalThis, function () {
  function create(options = {}) {
    const {
      exportButton, importButton, fileInput,
      serialize, importData, onStatus = () => {},
      documentRef = typeof document !== "undefined" ? document : null,
      URLRef = typeof URL !== "undefined" ? URL : null,
      BlobClass = typeof Blob !== "undefined" ? Blob : null,
      FileReaderClass = typeof FileReader !== "undefined" ? FileReader : null
    } = options;

    const readers = new Set();
    let destroyed = false;

    function exportProgram() {
      if (destroyed) return;
      try {
        const serialized = serialize();
        const blob = new BlobClass([serialized], { type: "application/json" });
        const url = URLRef.createObjectURL(blob);
        const link = documentRef.createElement("a");
        link.href = url;
        link.download = "robot-program.json";
        link.click();
        URLRef.revokeObjectURL(url);
        onStatus("Программа экспортирована в JSON");
      } catch (error) {
        onStatus("Нельзя экспортировать программу: " + error.message);
      }
    }

    function importFile(file) {
      if (!file || destroyed) return;
      const reader = new FileReaderClass();
      readers.add(reader);
      reader.onload = () => {
        readers.delete(reader);
        if (destroyed) return;
        try {
          const data = JSON.parse(String(reader.result || ""));
          const result = importData(data) || {};
          const warnings = result.warnings || [];
          onStatus(warnings.length
            ? "Программа загружена с предупреждениями: " + warnings.length
            : "Программа загружена из JSON");
        } catch (error) {
          onStatus("Ошибка JSON: программа не изменена");
        } finally {
          if (!destroyed && fileInput) fileInput.value = "";
        }
      };
      reader.onerror = () => {
        readers.delete(reader);
        if (destroyed) return;
        onStatus("Не удалось прочитать JSON-файл");
        if (fileInput) fileInput.value = "";
      };
      reader.onabort = () => {
        readers.delete(reader);
        if (destroyed) return;
        onStatus("Чтение JSON-файла отменено");
        if (fileInput) fileInput.value = "";
      };
      try {
        reader.readAsText(file);
      } catch (error) {
        readers.delete(reader);
        if (!destroyed) {
          onStatus("Не удалось прочитать JSON-файл");
          if (fileInput) fileInput.value = "";
        }
      }
    }

    function onImportButton() {
      if (!destroyed) fileInput?.click();
    }
    function onFileChange(event) {
      importFile(event.target.files?.[0]);
    }

    exportButton?.addEventListener("click", exportProgram);
    importButton?.addEventListener("click", onImportButton);
    fileInput?.addEventListener("change", onFileChange);

    function destroy() {
      if (destroyed) return;
      destroyed = true;
      readers.forEach(reader => {
        try { reader.abort(); } catch (_) {}
      });
      readers.clear();
      exportButton?.removeEventListener("click", exportProgram);
      importButton?.removeEventListener("click", onImportButton);
      fileInput?.removeEventListener("change", onFileChange);
    }

    return Object.freeze({ exportProgram, importFile, destroy });
  }

  return Object.freeze({ create });
});
