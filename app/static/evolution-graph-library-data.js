export function createLibraryDataController({ getGraph }) {
  let data = null;
  let pairs = new Map();

  async function load() {
    if (data) return data;
    const response = await fetch("/static/worlds/2d/evolution/library/index.json", { cache: "no-store" });
    if (!response.ok) throw new Error("Не удалось загрузить библиотеку карточек.");
    const loaded = await response.json();
    if (!Array.isArray(loaded.cards) || !Array.isArray(loaded.categories)) {
      throw new Error("Файл библиотеки имеет неверный формат.");
    }
    data = loaded;
    pairs = new Map();
    for (const pair of loaded.pairing?.pairs || []) {
      if (pair.card_ids?.length === 2) {
        pairs.set(pair.card_ids[0], pair.card_ids[1]);
        pairs.set(pair.card_ids[1], pair.card_ids[0]);
      }
    }
    return data;
  }

  function getCard(cardId) {
    return data?.cards?.find(card => card.id === cardId) || null;
  }

  function collectionFor(card) {
    const forms = card.compatible_forms || [];
    if (forms.includes("any") || (forms.includes("round") && forms.includes("square"))) return "common";
    if (forms.includes("round")) return "round";
    if (forms.includes("square")) return "square";
    return "common";
  }

  function isCompatible(card, branch) {
    const forms = card.compatible_forms || [];
    return forms.includes("any") || forms.includes(branch) || (forms.includes("round") && forms.includes("square"));
  }

  function findUsedNode(cardId, branch, excludedIds = []) {
    return getGraph().nodes.find(node =>
      node.branch === branch && node.cardId === cardId && !excludedIds.includes(node.id)
    ) || null;
  }

  function assignCard(node, card) {
    node.cardId = card.id;
    node.title = card.name;
    node.description = card.description || "";
  }

  return {
    load,
    getData: () => data,
    getPairs: () => pairs,
    getCard,
    collectionFor,
    isCompatible,
    findUsedNode,
    assignCard,
  };
}
