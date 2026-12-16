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

    function exportProgram() {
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
      if (!file) return;
      const reader = new FileReaderClass();
      reader.onload = () => {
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
          if (fileInput) fileInput.value = "";
        }
      };
      reader.onerror = () => {
        onStatus("Не удалось прочитать JSON-файл");
        if (fileInput) fileInput.value = "";
      };
      reader.readAsText(file);
    }

    function onImportButton() {
      fileInput?.click();
    }
    function onFileChange(event) {
      importFile(event.target.files?.[0]);
    }

    exportButton?.addEventListener("click", exportProgram);
    importButton?.addEventListener("click", onImportButton);
    fileInput?.addEventListener("change", onFileChange);

    function destroy() {
      exportButton?.removeEventListener("click", exportProgram);
      importButton?.removeEventListener("click", onImportButton);
      fileInput?.removeEventListener("change", onFileChange);
    }

    return Object.freeze({ exportProgram, importFile, destroy });
  }

  return Object.freeze({ create });
});
