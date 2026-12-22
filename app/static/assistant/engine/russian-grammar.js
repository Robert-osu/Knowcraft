(() => {
  "use strict";

  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  const VALENCY_URL = "/static/assistant/knowledge/russian-verb-valency.json?v=10";
  const NOUN_VALENCY_URL = "/static/assistant/knowledge/russian-noun-valency.json?v=1";
  const CASES = new Set(["nominative", "genitive", "dative", "accusative", "instrumental", "prepositional", "vocative"]);
  const CATEGORIES = new Set(["N", "A", "A2", "Pron", "PN", "GN", "SN", "LN", "Det", "Quant", "Predet", "Num", "Card", "ACard", "Ord", "DAP", "Numeral", "Digits", "Decimal", "Digit", "Sub10", "Sub100", "Sub1000", "Sub1000000", "Sub1000000000", "Sub1000000000000", "Dig", "MU", "SC", "RS", "N2", "N3", "CN", "NP", "Prep", "PP", "Adv", "AdV", "V", "V2", "V3", "VV", "VS", "VQ", "VA", "V2V", "V2S", "V2Q", "V2A", "VPSlash", "VP", "Comp", "Cl", "ClSlash", "SSlash", "Imp", "S", "IP", "IAdv", "IComp", "IDet", "IQuant", "QVP", "RP", "RCl", "QCl", "QS", "Conj", "DConj", "ConjVP", "ConjS", "ConjRS", "ListS", "ListRS", "ListAdv", "ListAdV", "ListIAdv", "ListNP", "ListAP", "ListCN", "ListDAP", "Tense", "Ant", "Temp", "Pol", "Utt", "PConj", "Voc", "Phr", "Text", "AP", "AdvCl", "Participle", "Gerund", "AdA", "AdN", "CAdv", "Subj", "Interj"]);
  const normalize = value => String(value || "").toLocaleLowerCase("ru").replace(/ё/g, "е").trim();
  let valencyPromise = null;
  let nounValencyPromise = null;

  function node(category, fields = {}) {
    if (!CATEGORIES.has(category)) throw new TypeError("Unknown Russian grammar category: " + category);
    return Object.freeze({ category, ...fields });
  }

  function validCase(value, fallback = "nominative") {
    const result = value || fallback;
    if (!CASES.has(result)) throw new TypeError("Unsupported Russian grammatical case: " + result);
    return result;
  }

  const FEATURE_VALUES = Object.freeze({
    number: new Set(["singular", "plural"]),
    gender: new Set(["masculine", "feminine", "neuter"]),
    tense: new Set(["present", "past", "future"]),
    aspect: new Set(["perfective", "imperfective", "unknown"]),
    mood: new Set(["indicative", "imperative", "conditional", "infinitive"]),
    polarity: new Set(["positive", "negative"]),
    anteriority: new Set(["anterior", "simultaneous"]),
    voice: new Set(["active", "passive"]),
    animacy: new Set(["animate", "inanimate"])
  });
  const FEATURE_KEYS = new Set([...Object.keys(FEATURE_VALUES), "person", "case"]);

  function normalizeFeatures(source = {}, options = {}) {
    if (!source || typeof source !== "object" || Array.isArray(source)) return null;
    const result = {};
    for (const [key, raw] of Object.entries(source)) {
      if (raw == null || !FEATURE_KEYS.has(key)) continue;
      let value = raw;
      if (key === "person") {
        value = Number(raw);
        if (![1, 2, 3].includes(value)) return null;
      } else if (key === "case") {
        if (!CASES.has(value)) return null;
      } else if (FEATURE_VALUES[key] && !FEATURE_VALUES[key].has(value)) {
        return null;
      }
      result[key] = value;
    }
    if (source.animate != null && result.animacy == null) {
      if (typeof source.animate !== "boolean") return null;
      result.animacy = source.animate ? "animate" : "inanimate";
    }
    if (options.freeze === false) return result;
    return Object.freeze(result);
  }

  function mergeFeatures(...sources) {
    const merged = {};
    for (const source of sources) {
      if (!source) continue;
      const normalized = normalizeFeatures(source, { freeze: false });
      if (!normalized) return null;
      Object.assign(merged, normalized);
    }
    return Object.freeze(merged);
  }

  async function loadValencyLexicon() {
    if (!valencyPromise) {
      valencyPromise = fetch(VALENCY_URL, { credentials: "same-origin", cache: "force-cache" })
        .then(async response => {
          if (!response.ok) throw new Error("Russian verb valency lexicon unavailable: " + response.status);
          const data = await response.json();
          if (data?.schema !== "knowcraft.russian-verb-valency" || !Array.isArray(data.verbs)) {
            throw new Error("Invalid Russian verb valency lexicon.");
          }
          const verbs = new Map();
          for (const entry of data.verbs) {
            const frameTypes = { V: [], V2: ["NP"], V3: ["NP", "NP"], VV: ["VP"], VS: ["S"], VQ: ["QS"], VA: ["AP"], V2V: ["NP", "VP"], V2S: ["NP", "S"], V2Q: ["NP", "QS"], V2A: ["NP", "AP"] };
            if (!entry?.lemma || !Object.prototype.hasOwnProperty.call(frameTypes, entry.category)
              || !["imperfective","perfective"].includes(entry.aspect)) continue;
            const expectedTypes = frameTypes[entry.category];
            const complements = Array.isArray(entry.complements) ? entry.complements : [];
            if (complements.length !== expectedTypes.length) continue;
            const invalidFrame = complements.some((item, index) => {
              const expectedType = expectedTypes[index];
              if (expectedType === "NP") return !CASES.has(item.case)
                || (item.preposition && typeof item.preposition !== "string");
              if (item.category !== expectedType) return true;
              if (item.preposition && typeof item.preposition !== "string") return true;
              return item.case != null && !CASES.has(item.case);
            });
            if (invalidFrame) continue;
            const key = normalize(entry.lemma);
            if (!verbs.has(key)) verbs.set(key, Object.freeze({
              ...entry,
              lemma: key,
              complements: Object.freeze(complements.map((item, index) => Object.freeze({
                ...item, category: item.category || expectedTypes[index]
              })))
            }));
          }
          return { data, verbs };
        })
        .catch(error => {
          valencyPromise = null;
          throw error;
        });
    }
    return valencyPromise;
  }

  async function loadNounValencyLexicon() {
    if(!nounValencyPromise){
      nounValencyPromise=fetch(NOUN_VALENCY_URL,{credentials:"same-origin",cache:"force-cache"})
        .then(async response=>{
          if(!response.ok)throw new Error("Russian noun valency lexicon unavailable: "+response.status);
          const data=await response.json();
          if(data?.schema!=="knowcraft.russian-noun-valency"||!Array.isArray(data.entries))throw new Error("Invalid Russian noun valency lexicon.");
          const nouns=new Map();
          for(const entry of data.entries){
            if(!entry?.lemma||!["N2","N3"].includes(entry.category))continue;
            const expected=entry.category==="N2"?1:2,complements=Array.isArray(entry.complements)?entry.complements:[];
            if(complements.length!==expected)continue;
            const invalid=complements.some(item=>!item||!CASES.has(item.case)||(item.preposition!=null&&typeof item.preposition!=="string"));
            if(invalid)continue;
            const key=normalize(entry.lemma);
            if(!nouns.has(key))nouns.set(key,Object.freeze({...entry,lemma:key,complements:Object.freeze(complements.map(item=>Object.freeze({...item})))}));
          }
          return{data,nouns};
        }).catch(error=>{nounValencyPromise=null;throw error;});
    }
    return nounValencyPromise;
  }

  async function getRelationalNoun(lemma) {
    const {nouns}=await loadNounValencyLexicon();
    const entry=nouns.get(normalize(lemma));
    if(!entry)return null;
    const lexical=await root.morphologyEngine?.getLexicalEntry?.(entry.lemma);
    if(lexical?.partOfSpeech!=="noun")return null;
    const head=mkN(entry.lemma,lexical);
    if(entry.category==="N2")return mkN2(head,entry.complements[0]);
    return mkN3(head,entry.complements[0],entry.complements[1]);
  }

  function mkN(lemma, lexical = {}) {
    if (!lemma) return null;
    return node("N", {
      lemma: normalize(lemma),
      gender: lexical.gender || null,
      animacy: lexical.animate ? "animate" : "inanimate",
      nounClass: lexical.nounClass || null
    });
  }

  const PERSONAL_PRONOUNS = Object.freeze({
    я: { person: 1, number: "singular", gender: null, forms: { nominative: "я", genitive: "меня", dative: "мне", accusative: "меня", instrumental: "мной", prepositional: "мне" } },
    ты: { person: 2, number: "singular", gender: null, forms: { nominative: "ты", genitive: "тебя", dative: "тебе", accusative: "тебя", instrumental: "тобой", prepositional: "тебе" } },
    он: { person: 3, number: "singular", gender: "masculine", forms: { nominative: "он", genitive: "его", dative: "ему", accusative: "его", instrumental: "им", prepositional: "нём" } },
    она: { person: 3, number: "singular", gender: "feminine", forms: { nominative: "она", genitive: "её", dative: "ей", accusative: "её", instrumental: "ею", prepositional: "ней" } },
    оно: { person: 3, number: "singular", gender: "neuter", forms: { nominative: "оно", genitive: "его", dative: "ему", accusative: "его", instrumental: "им", prepositional: "нём" } },
    мы: { person: 1, number: "plural", gender: null, forms: { nominative: "мы", genitive: "нас", dative: "нам", accusative: "нас", instrumental: "нами", prepositional: "нас" } },
    вы: { person: 2, number: "plural", gender: null, forms: { nominative: "вы", genitive: "вас", dative: "вам", accusative: "вас", instrumental: "вами", prepositional: "вас" } },
    они: { person: 3, number: "plural", gender: null, forms: { nominative: "они", genitive: "их", dative: "им", accusative: "их", instrumental: "ими", prepositional: "них" } },
    кто: { person: 3, number: "singular", gender: null, forms: { nominative: "кто", genitive: "кого", dative: "кому", accusative: "кого", instrumental: "кем", prepositional: "ком" } },
    что: { person: 3, number: "singular", gender: "neuter", forms: { nominative: "что", genitive: "чего", dative: "чему", accusative: "что", instrumental: "чем", prepositional: "чём" } }
  });

  function mkPron(lemma) {
    const normalized = normalize(lemma);
    const entry = PERSONAL_PRONOUNS[normalized];
    return entry ? node("Pron", { lemma: normalized, person: entry.person, number: entry.number, gender: entry.gender }) : null;
  }
  function mkA(lemma) {
    return lemma ? node("A", { lemma: normalize(lemma) }) : null;
  }

  function mkA2(lemma, complement = { case: "genitive" }) {
    if (!lemma || !complement?.case) return null;
    return node("A2", {
      lemma: normalize(lemma),
      complement: Object.freeze({
        role: complement.role || "complement",
        case: validCase(complement.case),
        preposition: complement.preposition || null
      })
    });
  }

  function mkCN(head, modifiers = []) {
    if (head?.category !== "N") return null;
    const normalizedModifiers = modifiers.filter(item => item?.category === "A");
    return node("CN", { head, modifiers: Object.freeze(normalizedModifiers), relationalComplements: Object.freeze([]) });
  }

  const CARDINALS = Object.freeze({
    1: { masculine: "один", feminine: "одна", neuter: "одно", plural: "одни" },
    2: { masculine: "два", feminine: "две", neuter: "два", plural: "два" },
    3: { masculine: "три", feminine: "три", neuter: "три", plural: "три" },
    4: { masculine: "четыре", feminine: "четыре", neuter: "четыре", plural: "четыре" },
    5: { masculine: "пять", feminine: "пять", neuter: "пять", plural: "пять" },
    6: { masculine: "шесть", feminine: "шесть", neuter: "шесть", plural: "шесть" },
    7: { masculine: "семь", feminine: "семь", neuter: "семь", plural: "семь" },
    8: { masculine: "восемь", feminine: "восемь", neuter: "восемь", plural: "восемь" },
    9: { masculine: "девять", feminine: "девять", neuter: "девять", plural: "девять" },
    10: { masculine: "десять", feminine: "десять", neuter: "десять", plural: "десять" }
  });

  const NUMERAL_UNITS = Object.freeze({0:"ноль",1:{masculine:"один",feminine:"одна",neuter:"одно"},2:{masculine:"два",feminine:"две",neuter:"два"},3:"три",4:"четыре",5:"пять",6:"шесть",7:"семь",8:"восемь",9:"девять"});
  const NUMERAL_TEENS=["десять","одиннадцать","двенадцать","тринадцать","четырнадцать","пятнадцать","шестнадцать","семнадцать","восемнадцать","девятнадцать"];
  const NUMERAL_TENS=["","","двадцать","тридцать","сорок","пятьдесят","шестьдесят","семьдесят","восемьдесят","девяносто"];
  const NUMERAL_HUNDREDS=["","сто","двести","триста","четыреста","пятьсот","шестьсот","семьсот","восемьсот","девятьсот"];
  function numeralUnit(value,gender="masculine"){const item=NUMERAL_UNITS[value];return typeof item==="string"?item:item?.[gender]||item?.masculine||null;}
  function renderUnder1000(value,gender="masculine"){const parts=[];const h=Math.floor(value/100),r=value%100;if(h)parts.push(NUMERAL_HUNDREDS[h]);if(r>=10&&r<20)parts.push(NUMERAL_TEENS[r-10]);else{const t=Math.floor(r/10),u=r%10;if(t)parts.push(NUMERAL_TENS[t]);if(u)parts.push(numeralUnit(u,gender));}return parts.join(" ");}
  function renderMagnitude(value, singular, paucal, plural) {
    const lastTwo = value % 100, last = value % 10;
    return lastTwo >= 11 && lastTwo <= 14 ? plural : last === 1 ? singular : last >= 2 && last <= 4 ? paucal : plural;
  }
  function renderRussianCardinal(value, gender = "masculine") {
    const n = Number(value);
    if (!Number.isSafeInteger(n) || n < 0 || n > 999999999999) return null;
    if (n === 0) return "ноль";
    const parts = [];
    const billions = Math.floor(n / 1000000000);
    const millions = Math.floor(n / 1000000) % 1000;
    const thousands = Math.floor(n / 1000) % 1000;
    const rest = n % 1000;
    if (billions) {
      parts.push(renderUnder1000(billions, "masculine"));
      parts.push(renderMagnitude(billions, "миллиард", "миллиарда", "миллиардов"));
    }
    if (millions) {
      parts.push(renderUnder1000(millions, "masculine"));
      parts.push(renderMagnitude(millions, "миллион", "миллиона", "миллионов"));
    }
    if (thousands) {
      parts.push(renderUnder1000(thousands, "feminine"));
      parts.push(renderMagnitude(thousands, "тысяча", "тысячи", "тысяч"));
    }
    if (rest) parts.push(renderUnder1000(rest, gender));
    return parts.join(" ");
  }
    const CARDINAL_WORD_FORMS = Object.freeze({
    "ноль":{genitive:"нуля",dative:"нулю",accusative:"ноль",instrumental:"нулём",prepositional:"нуле"},
    "один":{genitive:"одного",dative:"одному",accusativeInanimate:"один",accusativeAnimate:"одного",instrumental:"одним",prepositional:"одном"},
    "одна":{genitive:"одной",dative:"одной",accusative:"одну",instrumental:"одной",prepositional:"одной"},
    "одно":{genitive:"одного",dative:"одному",accusative:"одно",instrumental:"одним",prepositional:"одном"},
    "одни":{genitive:"одних",dative:"одним",accusativeInanimate:"одни",accusativeAnimate:"одних",instrumental:"одними",prepositional:"одних"},
    "два":{genitive:"двух",dative:"двум",accusativeInanimate:"два",accusativeAnimate:"двух",instrumental:"двумя",prepositional:"двух"},
    "две":{genitive:"двух",dative:"двум",accusativeInanimate:"две",accusativeAnimate:"двух",instrumental:"двумя",prepositional:"двух"},
    "три":{genitive:"трёх",dative:"трём",accusativeInanimate:"три",accusativeAnimate:"трёх",instrumental:"тремя",prepositional:"трёх"},
    "четыре":{genitive:"четырёх",dative:"четырём",accusativeInanimate:"четыре",accusativeAnimate:"четырёх",instrumental:"четырьмя",prepositional:"четырёх"},
    "пять":{genitive:"пяти",dative:"пяти",accusative:"пять",instrumental:"пятью",prepositional:"пяти"},
    "шесть":{genitive:"шести",dative:"шести",accusative:"шесть",instrumental:"шестью",prepositional:"шести"},
    "семь":{genitive:"семи",dative:"семи",accusative:"семь",instrumental:"семью",prepositional:"семи"},
    "восемь":{genitive:"восьми",dative:"восьми",accusative:"восемь",instrumental:"восемью",prepositional:"восьми"},
    "девять":{genitive:"девяти",dative:"девяти",accusative:"девять",instrumental:"девятью",prepositional:"девяти"},
    "десять":{genitive:"десяти",dative:"десяти",accusative:"десять",instrumental:"десятью",prepositional:"десяти"},
    "одиннадцать":{genitive:"одиннадцати",dative:"одиннадцати",accusative:"одиннадцать",instrumental:"одиннадцатью",prepositional:"одиннадцати"},
    "двенадцать":{genitive:"двенадцати",dative:"двенадцати",accusative:"двенадцать",instrumental:"двенадцатью",prepositional:"двенадцати"},
    "тринадцать":{genitive:"тринадцати",dative:"тринадцати",accusative:"тринадцать",instrumental:"тринадцатью",prepositional:"тринадцати"},
    "четырнадцать":{genitive:"четырнадцати",dative:"четырнадцати",accusative:"четырнадцать",instrumental:"четырнадцатью",prepositional:"четырнадцати"},
    "пятнадцать":{genitive:"пятнадцати",dative:"пятнадцати",accusative:"пятнадцать",instrumental:"пятнадцатью",prepositional:"пятнадцати"},
    "шестнадцать":{genitive:"шестнадцати",dative:"шестнадцати",accusative:"шестнадцать",instrumental:"шестнадцатью",prepositional:"шестнадцати"},
    "семнадцать":{genitive:"семнадцати",dative:"семнадцати",accusative:"семнадцать",instrumental:"семнадцатью",prepositional:"семнадцати"},
    "восемнадцать":{genitive:"восемнадцати",dative:"восемнадцати",accusative:"восемнадцать",instrumental:"восемнадцатью",prepositional:"восемнадцати"},
    "девятнадцать":{genitive:"девятнадцати",dative:"девятнадцати",accusative:"девятнадцать",instrumental:"девятнадцатью",prepositional:"девятнадцати"},
    "двадцать":{genitive:"двадцати",dative:"двадцати",accusative:"двадцать",instrumental:"двадцатью",prepositional:"двадцати"},
    "тридцать":{genitive:"тридцати",dative:"тридцати",accusative:"тридцать",instrumental:"тридцатью",prepositional:"тридцати"},
    "сорок":{genitive:"сорока",dative:"сорока",accusative:"сорок",instrumental:"сорока",prepositional:"сорока"},
    "пятьдесят":{genitive:"пятидесяти",dative:"пятидесяти",accusative:"пятьдесят",instrumental:"пятьюдесятью",prepositional:"пятидесяти"},
    "шестьдесят":{genitive:"шестидесяти",dative:"шестидесяти",accusative:"шестьдесят",instrumental:"шестьюдесятью",prepositional:"шестидесяти"},
    "семьдесят":{genitive:"семидесяти",dative:"семидесяти",accusative:"семьдесят",instrumental:"семьюдесятью",prepositional:"семидесяти"},
    "восемьдесят":{genitive:"восьмидесяти",dative:"восьмидесяти",accusative:"восемьдесят",instrumental:"восьмьюдесятью",prepositional:"восьмидесяти"},
    "девяносто":{genitive:"девяноста",dative:"девяноста",accusative:"девяносто",instrumental:"девяноста",prepositional:"девяноста"},
    "сто":{genitive:"ста",dative:"ста",accusative:"сто",instrumental:"ста",prepositional:"ста"},
    "двести":{genitive:"двухсот",dative:"двумстам",accusative:"двести",instrumental:"двумястами",prepositional:"двухстах"},
    "триста":{genitive:"трёхсот",dative:"трёмстам",accusative:"триста",instrumental:"тремястами",prepositional:"трёхстах"},
    "четыреста":{genitive:"четырёхсот",dative:"четырёмстам",accusative:"четыреста",instrumental:"четырьмястами",prepositional:"четырёхстах"},
    "пятьсот":{genitive:"пятисот",dative:"пятистам",accusative:"пятьсот",instrumental:"пятьюстами",prepositional:"пятистах"},
    "шестьсот":{genitive:"шестисот",dative:"шестистам",accusative:"шестьсот",instrumental:"шестьюстами",prepositional:"шестистах"},
    "семьсот":{genitive:"семисот",dative:"семистам",accusative:"семьсот",instrumental:"семьюстами",prepositional:"семистах"},
    "восемьсот":{genitive:"восьмисот",dative:"восьмистам",accusative:"восемьсот",instrumental:"восьмьюстами",prepositional:"восьмистах"},
    "девятьсот":{genitive:"девятисот",dative:"девятистам",accusative:"девятьсот",instrumental:"девятьюстами",prepositional:"девятистах"},
    "тысяча":{genitive:"тысячи",dative:"тысяче",accusative:"тысячу",instrumental:"тысячей",prepositional:"тысяче"},
    "тысячи":{genitive:"тысяч",dative:"тысячам",accusative:"тысячи",instrumental:"тысячами",prepositional:"тысячах"},
    "тысяч":{genitive:"тысяч",dative:"тысячам",accusative:"тысяч",instrumental:"тысячами",prepositional:"тысячах"},
    "миллиард":{genitive:"миллиарда",dative:"миллиарду",accusative:"миллиард",instrumental:"миллиардом",prepositional:"миллиарде"},
    "миллиарда":{genitive:"миллиардов",dative:"миллиардам",accusative:"миллиарда",instrumental:"миллиардами",prepositional:"миллиардах"},
    "миллиардов":{genitive:"миллиардов",dative:"миллиардам",accusative:"миллиардов",instrumental:"миллиардами",prepositional:"миллиардах"},
    "миллион":{genitive:"миллиона",dative:"миллиону",accusative:"миллион",instrumental:"миллионом",prepositional:"миллионе"},
    "миллиона":{genitive:"миллионов",dative:"миллионам",accusative:"миллиона",instrumental:"миллионами",prepositional:"миллионах"},
    "миллионов":{genitive:"миллионов",dative:"миллионам",accusative:"миллионов",instrumental:"миллионами",prepositional:"миллионах"}
  });
  function renderRussianCardinalInflected(value, gender="masculine", grammaticalCase="nominative", animate=false) {
    const base=renderRussianCardinal(value,gender);
    if(!base)return null;
    if(grammaticalCase==="nominative")return base;
    const words=base.split(/\s+/u),result=[],animateableUnits=new Set(["один","одна","одно","одни","два","две","три","четыре"]);
    for(let i=0;i<words.length;i++){
      const word=words[i],forms=CARDINAL_WORD_FORMS[word];
      if(!forms)return null;
      const animateUnit=animate&&i===words.length-1&&animateableUnits.has(word);
      const form=grammaticalCase==="accusative"
        ? (animateUnit?forms.accusativeAnimate||forms.accusative:forms.accusativeInanimate||forms.accusative)
        : forms[grammaticalCase];
      if(!form)return null;
      result.push(form);
    }
    return result.join(" ");
  }

function numeralAgreement(value){const n=Math.abs(Number(value))%100,last=n%10;return n>=11&&n<=14?"plural":last===1?"singular":"plural";}
  function mkNum(value) { const number=Number(value);return Number.isSafeInteger(number)&&number>=0&&number<=999999999999?node("Num",{value:number,number:numeralAgreement(number),surface:renderRussianCardinal(number)}):null; }
  const ORDINAL_LEMMAS = Object.freeze({
    1:"первый",2:"второй",3:"третий",4:"четвёртый",5:"пятый",6:"шестой",7:"седьмой",8:"восьмой",9:"девятый",10:"десятый",
    11:"одиннадцатый",12:"двенадцатый",13:"тринадцатый",14:"четырнадцатый",15:"пятнадцатый",16:"шестнадцатый",17:"семнадцатый",18:"восемнадцатый",19:"девятнадцатый",
    20:"двадцатый",30:"тридцатый",40:"сороковой",50:"пятидесятый",60:"шестидесятый",70:"семидесятый",80:"восьмидесятый",90:"девяностый",
    100:"сотый",200:"двухсотый",300:"трёхсотый",400:"четырёхсотый",500:"пятисотый",600:"шестисотый",700:"семисотый",800:"восьмисотый",900:"девятисотый",
    1000:"тысячный",1000000:"миллионный",1000000000:"миллиардный"
  });
  const ORDINAL_SCALE_MULTIPLIERS = Object.freeze({2:"двух",3:"трёх",4:"четырёх",5:"пяти",6:"шести",7:"семи",8:"восьми",9:"девяти",10:"десяти",11:"одиннадцати",12:"двенадцати",13:"тринадцати",14:"четырнадцати",15:"пятнадцати",16:"шестнадцати",17:"семнадцати",18:"восемнадцати",19:"девятнадцати",20:"двадцати"});
  function ordinalScaleNoun(group, scale) {
    const lastTwo=group%100,last=group%10;
    const form=last===1&&lastTwo!==11?"one":last>=2&&last<=4&&!(lastTwo>=12&&lastTwo<=14)?"few":"many";
    const forms=scale===1000?{one:"тысяча",few:"тысячи",many:"тысяч"}:scale===1000000?{one:"миллион",few:"миллиона",many:"миллионов"}:{one:"миллиард",few:"миллиарда",many:"миллиардов"};
    return forms[form];
  }
  function renderRussianOrdinalParts(value) {
    const n=Number(value);
    if(!Number.isSafeInteger(n)||n<1||n>999999999999)return null;
    if(ORDINAL_LEMMAS[n])return{prefix:"",lemma:ORDINAL_LEMMAS[n]};
    for(const scale of [1000000000,1000000,1000]){
      if(n<scale)continue;
      const group=Math.floor(n/scale),remainder=n%scale;
      if(remainder===0){
        const scaleLemma=ORDINAL_LEMMAS[scale];
        if(group===1)return{prefix:"",lemma:scaleLemma};
        const multiplier=ORDINAL_SCALE_MULTIPLIERS[group];
        return multiplier?{prefix:"",compoundPrefix:multiplier,lemma:scaleLemma}:null;
      }
      const scalePhrase=group===1
        ? ordinalScaleNoun(group,scale)
        : renderRussianCardinal(group,scale===1000?"feminine":"masculine")+" "+ordinalScaleNoun(group,scale);
      const tail=renderRussianOrdinalParts(remainder);
      return tail?{prefix:[scalePhrase,tail.prefix].filter(Boolean).join(" "),lemma:tail.lemma}:null;
    }
    const remainder=n%100;
    if(remainder===0)return null;
    const prefixValue=n-remainder;
    const tail=renderRussianOrdinalParts(remainder);
    const prefix=prefixValue?renderRussianCardinal(prefixValue):"";
    return tail?{prefix:[prefix,tail.prefix].filter(Boolean).join(" "),lemma:tail.lemma}:null;
  }

  function mkNumeralConstructor(name,...args){
    const val=x=>x&&typeof x==="object"?x.value??x.number??null:Number.isFinite(Number(x))?Number(x):null;
    const wrap=(category,value,extra={})=>value==null?null:node(category,{value,...extra,surface:extra.surface||(["Sub10","Sub100","Sub1000","Sub1000000","Sub1000000000","Sub1000000000000","Numeral"].includes(category)?renderRussianCardinal(value):String(value))});
    const a=val(args[0]),b=val(args[1]);let value=null,category="Numeral";
    if(/^n[2-9]$/.test(name))return wrap("Digit",Number(name.slice(1)));
    if(/^D_[0-9]$/.test(name))return wrap("Dig",Number(name.slice(2)));
    if(name==="pot01")return wrap("Sub10",1,{justOne:true});
    if(name==="pot0")return wrap("Sub10",a);
    if(name==="pot0as1"||name==="pot1as2"||name==="pot2as3"||name==="pot3as4"||name==="pot4as5")return wrap(({pot0as1:"Sub100",pot1as2:"Sub1000",pot2as3:"Sub1000000",pot3as4:"Sub1000000000",pot4as5:"Sub1000000000000"})[name],a);
    if(name==="pot110")return wrap("Sub100",10);if(name==="pot111")return wrap("Sub100",11);
    if(name==="pot1to19")return wrap("Sub100",10+a);if(name==="pot1")return wrap("Sub100",a*10);if(name==="pot1plus")return wrap("Sub100",a*10+b);
    if(name==="pot21")return wrap("Sub1000",100);if(name==="pot2")return wrap("Sub1000",a*100);if(name==="pot2plus")return wrap("Sub1000",a*100+b);
    if(name==="pot31")return wrap("Sub1000000",1000);if(name==="pot3")return wrap("Sub1000000",a*1000);if(name==="pot3plus")return wrap("Sub1000000",a*1000+b);
    if(name==="pot41")return wrap("Sub1000000000",1000000);if(name==="pot4")return wrap("Sub1000000000",a*1000000);if(name==="pot4plus")return wrap("Sub1000000000",a*1000000+b);
    if(name==="pot51")return wrap("Sub1000000000000",1000000000);if(name==="pot5")return wrap("Sub1000000000000",a*1000000000);if(name==="pot5plus")return wrap("Sub1000000000000",a*1000000000+b);
    if(name==="IDig")return node("Digits",{value:a,surface:args[0]?.surface??String(a),tail:1});
    if(name==="IIDig"){const surface=String(args[0]?.surface??a)+String(args[1]?.surface??b);return node("Digits",{value:Number(surface),surface,tail:(args[1]?.tail||1)+1});}
    if(name==="PosDecimal")return node("Decimal",{value:a,surface:args[0]?.surface??String(a),negative:false});
    if(name==="NegDecimal")return node("Decimal",{value:-a,surface:"-"+String(args[0]?.surface??a),negative:true});
    if(name==="IFrac"){const left=val(args[0]),right=val(args[1]),surface=String(args[0]?.surface??left)+"."+String(args[1]?.surface??right);return node("Decimal",{value:Number(surface),surface,negative:left<0});}
    if(name==="pot3decimal"||name==="pot4decimal"||name==="pot5decimal"){
      const factor=name==="pot3decimal"?1000:name==="pot4decimal"?1000000:1000000000;
      const scale=name==="pot3decimal"?"тысячи":name==="pot4decimal"?"миллиона":"миллиарда";
      const decimalSurface=String(args[0]?.surface??a)+" "+scale;
      return wrap(name==="pot3decimal"?"Sub1000000":name==="pot4decimal"?"Sub1000000000":"Sub1000000000000",a*factor,{decimal:true,surface:decimalSurface});
    }
    if(name==="num")return wrap("Numeral",a,{surface:args[0]?.decimal?args[0]?.surface:renderRussianCardinal(a),ordinalParts:args[0]?.decimal?null:renderRussianOrdinalParts(a)});
    return null;
  }

  function mkNumCN(numeral, nounPhrase) {
    if (numeral?.category !== "Num" || nounPhrase?.category !== "CN") return null;
    return node("CN", { ...nounPhrase, numeral, agreement: Object.freeze({ number: numeralAgreement(numeral.value), gender: nounPhrase.head.gender || "masculine", person: 3 }) });
  }

  async function realizeNumeralCN(cn, agreement, grammaticalCase, animate) {
    const value=Number(cn.numeral.value),gender=agreement.gender||cn.head.gender||"masculine",animated=grammaticalCase==="accusative"&&animate;
    const generated=renderRussianCardinal(value,gender),masculineGenerated=renderRussianCardinal(value,"masculine");
    const surface=cn.numeral.surface,custom=surface&&surface!==generated&&surface!==masculineGenerated?surface:null;
    const explicit=cn.numeral.forms?.[grammaticalCase];
    let numeral=explicit||null;
    if(!numeral&&custom){
      if(/^\d+(?:[.,]\d+)?$/u.test(custom))numeral=custom;
      else if(["nominative","accusative"].includes(grammaticalCase))numeral=custom;
      else return null;
    }
    if(!numeral)numeral=renderRussianCardinalInflected(value,gender,grammaticalCase,animated);
    if(!numeral)return null;
    const lastTwo=value%100,last=value%10,one=last===1&&lastTwo!==11,small=last>=2&&last<=4&&!(lastTwo>=12&&lastTwo<=14),oblique=!["nominative","accusative"].includes(grammaticalCase);
    const nounNumber=oblique?"plural":one?"singular":small&&!animated?"singular":"plural";
    const nounCase=oblique?grammaticalCase:one?(animated?"genitive":grammaticalCase):"genitive";
    const adjectiveNumber=oblique?"plural":one?"singular":"plural";
    const adjectiveCase=oblique?grammaticalCase:one?(animated?"genitive":grammaticalCase):"genitive";
    const morphology=root.morphologyEngine;
    if(typeof morphology?.realizePhrase!=="function")return null;
    const headIndex=cn.modifiers.length,adjectiveFeatures={case:adjectiveCase,number:adjectiveNumber,gender,animate:animated};
    const parts=cn.modifiers.map(modifier=>({lemma:modifier.lemma,partOfSpeech:"adjective",agreeWith:headIndex,features:adjectiveFeatures}));
    parts.push({lemma:cn.head.lemma,partOfSpeech:"noun",features:{case:nounCase,number:nounNumber,animate:animated}});
    const noun=String(await morphology.realizePhrase(parts)||"").trim();
    return noun?numeral+" "+noun:null;
  }

function mkDet(lemma, options = {}) {
    const normalized = normalize(lemma);
    return normalized ? node("Det", { lemma: normalized, number: options.number || null, forms: options.forms ? Object.freeze({ ...options.forms }) : null }) : null;
  }

  function mkDetCN(determiner, nounPhrase) {
    if (determiner?.category !== "Det" || nounPhrase?.category !== "CN") return null;
    const collectiveQuantity = determiner.lemma === "много";
    return node("CN", {
      ...nounPhrase,
      determiner,
      numeral: determiner.numeral?.value != null
        ? Object.freeze({ value: Number(determiner.numeral.value), surface: determiner.numeral.surface || null })
        : nounPhrase.numeral || null,
      agreement: collectiveQuantity
        ? Object.freeze({ person: 3, number: "singular", gender: "neuter" })
        : determiner.agreement || nounPhrase.agreement
    });
  }
  function mkQuant(lemma, options = {}) {
    if (!lemma && !["article", "indefinite-article", "definite-article"].includes(options.kind)) return null;
    return node("Quant", { lemma: lemma ? normalize(lemma) : null, kind: options.kind || "lexical", forms: options.forms ? Object.freeze({ ...options.forms }) : null, number: options.number || null });
  }
  function mkPredet(lemma, options = {}) {
    if (!lemma) return null;
    return node("Predet", { lemma: normalize(lemma), forms: options.forms ? Object.freeze({ ...options.forms }) : null });
  }
  function mkDetQuant(quant, numeral) {
    if (quant?.category !== "Quant" || numeral?.category !== "Num") return null;
    return node("Det", { quant, numeral, agreement: Object.freeze({ number: numeral.number || (numeral.value === 1 ? "singular" : "plural") }) });
  }
  function mkDetQuantOrd(quant, numeral, ordinal) {
    const det = mkDetQuant(quant, numeral);
    if (!det || ordinal?.category !== "Ord") return null;
    return node("Det", { ...det, ordinal });
  }
  function mkNumSg() { return node("Num", { number: "singular", size: "one", surface: "" }); }
  function mkNumPl() { return node("Num", { number: "plural", size: "all", surface: "" }); }
  function mkNumCard(card) {
    if (card?.category !== "Card" || card.value == null) return null;
    return node("Num", { value: card.value, surface: card.surface || renderRussianCardinal(card.value), number: numeralAgreement(card.value), card });
  }
  function mkACard(text) {
    return text == null || String(text).trim() === "" ? null : node("ACard", { text: String(text).trim() });
  }
  function mkCard(kind, value, surface = null) {
    if (!["digits", "decimal", "numeral"].includes(kind) || value == null) return null;
    const numericSource = kind === "decimal" ? String(value).replace(",", ".") : value;
    const numeric = Number(numericSource);
    return node("Card", { kind, value: Number.isFinite(numeric) ? numeric : null, surface: surface == null ? String(value) : String(surface) });
  }
  function mkNumDigits(value) { return mkCard("digits", value); }
  function mkNumDecimal(value) { return mkCard("decimal", value); }
  function mkNumNumeral(value) { return mkCard("numeral", value?.category === "Numeral" ? value.value : value, value?.surface || value?.text || null); }
  function mkNumeral(value, surface = null) {
    if (value == null && !surface) return null;
    return node("Numeral", { value: Number.isFinite(Number(value)) ? Number(value) : value, surface: surface || String(value) });
  }
  function mkMU(text, options = {}) {
    if (!text) return null;
    return node("MU", { text: String(text), gender: options.gender || "masculine" });
  }
  function mkAdNum(adverb,card) {
    if(!adverb||card?.category!=="Card"||!card.surface)return null;
    if(adverb.category==="AdN"&&adverb.comparative){
      const comparative=Object.freeze({...adverb.comparative,punctuation:false});
      const surface=[comparative.text,comparative.preposition,card.surface].filter(Boolean).join(" ");
      return node("Card",{...card,surface,modifier:comparative.text,comparative});
    }
    const modifier=normalize(typeof adverb==="string"?adverb:adverb.text||adverb.lemma||adverb.surface);
    return modifier?node("Card",{...card,surface:modifier+" "+card.surface,modifier}):null;
  }
  function mkOrd(kind,value,surface=null) {
    if(!["digits","numeral","superlative","numeral-superlative"].includes(kind)||value==null)return null;
    const raw=value?.value??value,valueText=value?.lemma||raw;
    const ordinalParts=value?.ordinalParts||(kind==="digits"||kind==="numeral"?renderRussianOrdinalParts(raw):null);
    return node("Ord",{kind,value:valueText,...(surface?{surface:String(surface)}:{}),ordinalParts:ordinalParts||null});
  }
  function mkOrdDigits(value) { return mkOrd("digits", value); }
  function mkOrdNumeral(value) { return mkOrd("numeral", value); }
  function mkOrdSuperl(adjective) { return adjective?.category === "A" ? mkOrd("superlative", adjective) : null; }
  function mkOrdNumeralSuperl(numeral, adjective) {
    if (numeral?.category !== "Numeral" || adjective?.category !== "A" || !numeral.ordinalParts) return null;
    return node("Ord", {
      kind: "numeral-superlative",
      value: adjective.lemma,
      numeral: Object.freeze({
        value: numeral.value,
        surface: numeral.surface || numeral.text || null,
        ordinalParts: numeral.ordinalParts
      })
    });
  }
  function mkIndefArt() { return mkQuant(null, { kind: "indefinite-article" }); }
  function mkDefArt() { return mkQuant(null, { kind: "definite-article" }); }
  function mkPossPron(pronoun) {
    if (pronoun?.category !== "Pron") return null;
    const forms = {
      я: { masculine: "мой", feminine: "моя", neuter: "моё", plural: "мои" },
      ты: { masculine: "твой", feminine: "твоя", neuter: "твоё", plural: "твои" },
      он: { masculine: "его", feminine: "его", neuter: "его", plural: "его" },
      она: { masculine: "её", feminine: "её", neuter: "её", plural: "её" },
      оно: { masculine: "его", feminine: "его", neuter: "его", plural: "его" },
      мы: { masculine: "наш", feminine: "наша", neuter: "наше", plural: "наши" },
      вы: { masculine: "ваш", feminine: "ваша", neuter: "ваше", plural: "ваши" },
      они: { masculine: "их", feminine: "их", neuter: "их", plural: "их" }
    }[pronoun.lemma];
    if (!forms) return null;
    const inflectable = { я: "мой", ты: "твой", мы: "наш", вы: "ваш" }[pronoun.lemma];
    return inflectable ? mkQuant(inflectable, { kind: "possessive" })
      : mkQuant(forms.masculine, { kind: "possessive", forms });
  }
  function nameForms(text, forms) {
    if(forms!==undefined&&(!forms||typeof forms!=="object"||Array.isArray(forms)||Object.entries(forms).some(([grammaticalCase,value])=>!CASES.includes(grammaticalCase)||typeof value!=="string"||!value.trim())))return null;
    return Object.freeze({ ...(forms || {}), nominative: forms?.nominative || String(text) });
  }
  function inferGivenNameForms(text, sex) {
    const value=String(text||""),lower=value.toLocaleLowerCase("ru"),forms={};
    const put=(genitive,dative,accusative,instrumental,prepositional)=>Object.assign(forms,{genitive,dative,accusative,instrumental,prepositional});
    if(sex==="male"){
      const irregulars={
        "павел":{genitive:"Павла",dative:"Павлу",accusative:"Павла",instrumental:"Павлом",prepositional:"Павле"},
        "лев":{genitive:"Льва",dative:"Льву",accusative:"Льва",instrumental:"Львом",prepositional:"Льве"},
        "пётр":{genitive:"Петра",dative:"Петру",accusative:"Петра",instrumental:"Петром",prepositional:"Петре"}
      };
      if(irregulars[lower])return irregulars[lower];
      if(lower.endsWith("ий")){
        const stem=value.slice(0,-2);put(stem+"ия",stem+"ию",stem+"ия",stem+"ием",stem+"ии");
      }else if(/(?:ей|ай|яй)$/u.test(lower)){
        const stem=value.slice(0,-1);put(stem+"я",stem+"ю",stem+"я",stem+"ем",stem+"е");
      }else if(lower.endsWith("ь")){
        const stem=value.slice(0,-1);put(stem+"я",stem+"ю",stem+"я",stem+"ем",stem+"е");
      }else if(lower.endsWith("а")){
        const stem=value.slice(0,-1),soft=/[гкхжчшщ]$/iu.test(stem),ending=/[жчшщ]$/iu.test(stem)?"ей":"ой";
        put(stem+(soft?"и":"ы"),stem+"е",stem+"у",stem+ending,stem+"е");
      }else if(lower.endsWith("я")){
        const stem=value.slice(0,-1);put(stem+"и",stem+"е",stem+"ю",stem+"ёй",stem+"е");
      }else if(/(?:ич|ыч)$/u.test(lower)){
        put(value+"а",value+"у",value+"а",value+"ем",value+"е");
      }else if(/[бвгджзйклмнпрстфхцчшщ]$/iu.test(lower)){
        put(value+"а",value+"у",value+"а",value+"ом",value+"е");
      }
    }else{
      if(lower.endsWith("ия")){
        const stem=value.slice(0,-2);put(stem+"ии",stem+"ии",stem+"ию",stem+"ией",stem+"ии");
      }else if(lower.endsWith("я")){
        const stem=value.slice(0,-1);put(stem+"и",stem+"е",stem+"ю",stem+"ей",stem+"е");
      }else if(lower.endsWith("а")){
        const stem=value.slice(0,-1),soft=/[гкхжчшщ]$/iu.test(stem),ending=/[жчшщ]$/iu.test(stem)?"ей":"ой";
        put(stem+(soft?"и":"ы"),stem+"е",stem+"у",stem+ending,stem+"е");
      }else if(lower.endsWith("ь")){
        const stem=value.slice(0,-1);put(stem+"и",stem+"и",value,stem+"ью",stem+"и");
      }
    }
    return forms;
  }
  function surnameFormsForSuffix(stem, masculineSuffix, feminineSuffix, pluralSuffix, masculineCase, feminineCase) {
    const male={nominative:stem+masculineSuffix,genitive:masculineCase.genitive,dative:masculineCase.dative,accusative:masculineCase.accusative,instrumental:masculineCase.instrumental,prepositional:masculineCase.prepositional};
    const female={nominative:stem+feminineSuffix,genitive:feminineCase.genitive,dative:feminineCase.dative,accusative:feminineCase.accusative,instrumental:feminineCase.instrumental,prepositional:feminineCase.prepositional};
    const plural={nominative:stem+pluralSuffix,genitive:stem+"ых",dative:stem+"ым",accusative:stem+"ых",instrumental:stem+"ыми",prepositional:stem+"ых"};
    return{male,female,plural};
  }
  function inferSurnameForms(text) {
    const value=String(text||""),lower=value.toLocaleLowerCase("ru");
    if(/(?:ко|енко|их|ых)$/u.test(lower))return{male:{},female:{},plural:{}};
    if(/(?:ова|ева|ина|ына)$/u.test(lower)){
      const stem=value.slice(0,-1);
      const female={nominative:value,genitive:stem+"ой",dative:stem+"ой",accusative:stem+"у",instrumental:stem+"ой",prepositional:stem+"ой"};
      const plural={nominative:stem+"ы",genitive:stem+"ых",dative:stem+"ым",accusative:stem+"ых",instrumental:stem+"ыми",prepositional:stem+"ых"};
      return{male:{},female,plural};
    }
    if(/(?:ая|яя)$/u.test(lower)){
      const soft=lower.endsWith("яя"),stem=value.slice(0,-2);
      const female=soft
        ? {nominative:value,genitive:stem+"ей",dative:stem+"ей",accusative:stem+"юю",instrumental:stem+"ей",prepositional:stem+"ей"}
        : {nominative:value,genitive:stem+"ой",dative:stem+"ой",accusative:stem+"ую",instrumental:stem+"ой",prepositional:stem+"ой"};
      const plural={nominative:stem+(soft?"ие":"ые"),genitive:stem+(soft?"их":"ых"),dative:stem+(soft?"им":"ым"),accusative:stem+(soft?"их":"ых"),instrumental:stem+(soft?"ими":"ыми"),prepositional:stem+(soft?"их":"ых")};
      return{male:{},female,plural};
    }
    if(/(?:ов|ев|ин|ын)$/u.test(lower)){
      const maleCase={genitive:value+"а",dative:value+"у",accusative:value+"а",instrumental:value+"ым",prepositional:value+"е"};
      const femaleCase={genitive:value+"ой",dative:value+"ой",accusative:value+"у",instrumental:value+"ой",prepositional:value+"ой"};
      const plural={nominative:value+"ы",genitive:value+"ых",dative:value+"ым",accusative:value+"ых",instrumental:value+"ыми",prepositional:value+"ых"};
      return{male:{nominative:value,...maleCase},female:{nominative:value+"а",...femaleCase},plural};
    }
    if(lower.endsWith("ский")||lower.endsWith("цкий")){
      const stem=value.slice(0,-2),femaleStem=stem;
      return{male:{nominative:value,genitive:stem+"ого",dative:stem+"ому",accusative:stem+"ого",instrumental:stem+"им",prepositional:stem+"ом"},female:{nominative:femaleStem+"ая",genitive:femaleStem+"ой",dative:femaleStem+"ой",accusative:femaleStem+"ую",instrumental:femaleStem+"ой",prepositional:femaleStem+"ой"},plural:{nominative:stem+"ие",genitive:stem+"их",dative:stem+"им",accusative:stem+"их",instrumental:stem+"ими",prepositional:stem+"их"}};
    }
    if(lower.endsWith("ой")||lower.endsWith("ый")){
      const ending=lower.endsWith("ой")?"ой":"ый",stem=value.slice(0,-2),femaleStem=stem;
      return{male:{nominative:value,genitive:stem+"ого",dative:stem+"ому",accusative:stem+"ого",instrumental:stem+"ым",prepositional:stem+"ом"},female:{nominative:femaleStem+"ая",genitive:femaleStem+"ой",dative:femaleStem+"ой",accusative:femaleStem+"ую",instrumental:femaleStem+"ой",prepositional:femaleStem+"ой"},plural:{nominative:stem+"ые",genitive:stem+"ых",dative:stem+"ым",accusative:stem+"ых",instrumental:stem+"ыми",prepositional:stem+"ых"}};
    }
    if(lower.endsWith("ий")){
      const stem=value.slice(0,-2);
      return{male:{nominative:value,genitive:stem+"его",dative:stem+"ему",accusative:stem+"его",instrumental:stem+"им",prepositional:stem+"ем"},female:{nominative:stem+"яя",genitive:stem+"ей",dative:stem+"ей",accusative:stem+"юю",instrumental:stem+"ей",prepositional:stem+"ей"},plural:{nominative:stem+"ие",genitive:stem+"их",dative:stem+"им",accusative:stem+"их",instrumental:stem+"ими",prepositional:stem+"их"}};
    }
    return{male:{},female:{},plural:{}};
  }
  function mkGN(text, options = {}) {
    if (!text) return null;
    const sex = options.sex || (options.gender === "feminine" ? "female" : "male");
    if (!["male", "female"].includes(sex)) return null;
    const forms=nameForms(text,{...inferGivenNameForms(text,sex),...(options.forms||{})});
    return forms?node("GN",{text:String(text),sex,gender:sex==="female"?"feminine":"masculine",forms}):null;
  }
  function mkSN(text, options = {}) {
    if (!text) return null;
    const inferred=inferSurnameForms(text);
    const maleForms=nameForms(text,{...inferred.male,...(options.maleForms||options.forms?.male||{})});
    const femaleForms=nameForms(text,{...inferred.female,...(options.femaleForms||options.forms?.female||{})});
    const pluralForms=nameForms(text,{...inferred.plural,...(options.pluralForms||options.forms?.plural||{})});
    if(!maleForms||!femaleForms||!pluralForms)return null;
    return node("SN",{text:String(text),maleForms,femaleForms,pluralForms});
  }
  function inferLocationNameForms(text,declensionClass) {
    const value=String(text||""),stem=value;
    if(declensionClass==="indeclinable")return Object.fromEntries(["nominative","genitive","dative","accusative","instrumental","prepositional"].map(c=>[c,value]));
    if(declensionClass==="masculine-hard")return{nominative:value,genitive:stem+"а",dative:stem+"у",accusative:stem,instrumental:stem+"ом",prepositional:stem+"е"};
    if(declensionClass==="masculine-soft"){
      const base=value.replace(/[йь]$/u,"");
      return{nominative:value,genitive:base+"я",dative:base+"ю",accusative:base+"я",instrumental:base+"ем",prepositional:base+"е"};
    }
    if(declensionClass==="feminine-a"){
      const base=value.replace(/а$/u,""),i=/[гкхжчшщц]$/u.test(base);
      return{nominative:value,genitive:base+(i?"и":"ы"),dative:base+"е",accusative:base+"у",instrumental:base+"ой",prepositional:base+"е"};
    }
    if(declensionClass==="feminine-ia"){
      const base=value.replace(/ия$/u,"");
      return{nominative:value,genitive:base+"ии",dative:base+"ии",accusative:base+"ию",instrumental:base+"ией",prepositional:base+"ии"};
    }
    if(declensionClass==="feminine-ya"){
      const base=value.replace(/я$/u,"");
      return{nominative:value,genitive:base+"и",dative:base+"е",accusative:base+"ю",instrumental:base+"ей",prepositional:base+"е"};
    }
    if(declensionClass==="neuter-ovo"){
      const base=value.replace(/(?:ово|ево|ино|ыно)$/u,"");
      return{nominative:value,genitive:base+"ова",dative:base+"ову",accusative:value,instrumental:base+"овом",prepositional:base+"ове"};
    }
    return null;
  }
  function mkLN(text, options = {}) {
    if(!text)return null;
    const gender=options.gender||"masculine",number=options.number||"singular";
    if(!["masculine","feminine","neuter"].includes(gender)||!["singular","plural"].includes(number))return null;
    const inferred=options.declensionClass?inferLocationNameForms(text,options.declensionClass):{};
    if(options.declensionClass&&!inferred)return null;
    const forms=nameForms(text,{...inferred,...(options.forms||{})});
    if(!forms)return null;
    return node("LN",{text:String(text),forms,complementCase:options.complementCase||options.case||"prepositional",preposition:options.preposition||"в",gender,number,animate:Boolean(options.animate),...(options.declensionClass?{declensionClass:options.declensionClass}:{})});
  }
  function mkGivenName(givenName) {
    if (givenName?.category !== "GN") return null;
    return node("NP", {
      properName: { text: givenName.text, forms: givenName.forms },
      grammaticalCase: "nominative", caseExplicit: false,
      agreement: normalizeFeatures({ person: 3, number: "singular", gender: givenName.gender }),
      animate: true
    });
  }
  function mkSurnameNP(surname, sex, plural = false) {
    if (surname?.category !== "SN") return null;
    const forms = plural ? surname.pluralForms : sex === "female" ? surname.femaleForms : surname.maleForms;
    const gender = plural ? null : sex === "female" ? "feminine" : "masculine";
    return node("NP", {
      properName: { text: surname.text, forms },
      grammaticalCase: "nominative", caseExplicit: false,
      agreement: normalizeFeatures({ person: 3, number: plural ? "plural" : "singular", gender }),
      animate: true
    });
  }
  function mkMaleSurname(surname) { return mkSurnameNP(surname, "male"); }
  function mkFemaleSurname(surname) { return mkSurnameNP(surname, "female"); }
  function mkPlSurname(surname) { return mkSurnameNP(surname, null, true); }
  function mkFullName(givenName, surname) {
    if (givenName?.category !== "GN" || surname?.category !== "SN") return null;
    const surnameForms = givenName.sex === "female" ? surname.femaleForms : surname.maleForms;
    const forms = {};
    for (const grammaticalCase of ["nominative", "genitive", "dative", "accusative", "instrumental", "prepositional"]) {
      const first = givenName.forms?.[grammaticalCase], last = surnameForms?.[grammaticalCase];
      if (first && last) forms[grammaticalCase] = first + " " + last;
    }
    return node("NP", {
      properName: { text: givenName.text + " " + surname.text, forms: nameForms(givenName.text + " " + surname.text, forms) },
      grammaticalCase: "nominative", caseExplicit: false,
      agreement: normalizeFeatures({ person: 3, number: "singular", gender: givenName.gender }),
      animate: true
    });
  }
  function mkUseLN(locationName) {
    if (locationName?.category !== "LN") return null;
    return node("NP", {
      properName: { text: locationName.text, forms: locationName.forms, adjectivePhrase: locationName.adjectivePhrase },
      grammaticalCase: "nominative", caseExplicit: false,
      agreement: normalizeFeatures({ person: 3, number: locationName.number, gender: locationName.gender }),
      animate: locationName.animate
    });
  }
  function mkPlainLN(locationName) { return mkUseLN(locationName); }
  function mkInLN(locationName) {
    const phrase = mkUseLN(locationName);
    if (!phrase) return null;
    return node("Adv", {
      derivation: "prepositional-adverb",
      preposition: mkPrep(locationName.preposition || "в", locationName.complementCase || "prepositional"),
      phrase
    });
  }
  function mkAdjLN(adjectivePhrase, locationName) {
    if (adjectivePhrase?.category !== "AP" || locationName?.category !== "LN") return null;
    return node("LN", { ...locationName, adjectivePhrase });
  }

  function mkPN(text, options = {}) {
    if (!text) return null;
    const forms=options.forms?nameForms(text,options.forms):null;
    if(options.forms&&!forms)return null;
    return node("PN",{text:String(text),gender:options.gender||"masculine",number:options.number||"singular",animate:Boolean(options.animate),forms});
  }
  function mkUsePN(properName) {
    return properName?.category === "PN" ? node("NP", { properName, text: properName.text, grammaticalCase: "nominative", caseExplicit: false, agreement: normalizeFeatures({ person: 3, number: properName.number, gender: properName.gender }), animate: properName.animate }) : null;
  }
  function mkUsePron(pronoun) { return pronoun?.category === "Pron" ? mkNP(pronoun) : null; }
  function mkDetNP(determiner) {
    if (determiner?.category !== "Det") return null;
    const agreement = determiner.agreement || { person: 3, number: "singular", gender: "neuter" };
    return node("NP", { detOnly: determiner, grammaticalCase: "nominative", caseExplicit: false, agreement: normalizeFeatures(agreement), animate: false });
  }
  function mkDetCNNP(determiner, commonNoun) {
    if (determiner?.category !== "Det" || commonNoun?.category !== "CN") return null;
    return mkNP(mkDetCN(determiner, commonNoun), { number: determiner.agreement?.number });
  }


  async function realizeDeterminer(determiner, agreement, grammaticalCase, animate) {
    if (Array.isArray(determiner?.members)) {
      const parts = [];
      for (const member of determiner.members) {
        const base = member?.category === "DAP" ? member.determiner : member;
        let phrase = await realizeDeterminer(base, agreement, grammaticalCase, animate);
        if (!phrase) return null;
        if (member?.adjectivePhrase) {
          const adjective = await root.syntaxGenerator?.realizeAP?.(member.adjectivePhrase, agreement, grammaticalCase);
          if (!adjective) return null;
          phrase += " " + adjective;
        }
        parts.push(phrase);
      }
      return formatCoordination(parts,determiner.conjunction||"и");
    }
    const number = agreement.number || determiner?.agreement?.number || "singular";
    const gender = agreement.gender || "masculine";
    if (determiner?.quant) {
      const quant = determiner.quant;
      const numeral = determiner.numeral;
      const ordinal = determiner.ordinal;
      const pieces = [];
      if (quant.kind !== "definite-article" && quant.kind !== "indefinite-article") {
        const form = quant.forms?.[number === "plural" ? "plural" : gender]
          || quant.forms?.[gender] || quant.forms?.default;
        const inflected = form || (quant.lemma === "этот" || quant.lemma === "мой"
          ? await realizeDeterminer({ lemma: quant.lemma }, agreement, grammaticalCase, animate)
          : quant.lemma ? await root.morphologyEngine?.inflect?.(quant.lemma, {
            partOfSpeech: "adjective", case: grammaticalCase, number, gender, animate
          }) : null);
        if (!inflected) return null;
        pieces.push(inflected);
      }
      if (numeral?.value != null) {
        const value=Number(numeral.value),generated=renderRussianCardinal(value,gender),masculineGenerated=renderRussianCardinal(value,"masculine");
        const custom=numeral.surface&&numeral.surface!==generated&&numeral.surface!==masculineGenerated?numeral.surface:null;
        const form=numeral.forms?.[grammaticalCase]||(custom&&/^\d+(?:[.,]\d+)?$/u.test(custom)?custom:custom&&["nominative","accusative"].includes(grammaticalCase)?custom:custom?null:renderRussianCardinalInflected(value,gender,grammaticalCase,animate&&grammaticalCase==="accusative"));
        if(!form)return null;
        pieces.push(form);
      } else if (numeral?.surface) pieces.push(numeral.surface);
      if (ordinal) {
        if (ordinal.surface) pieces.push(ordinal.surface);
        else if (ordinal.kind === "superlative" && ordinal.value) {
          const most = await root.morphologyEngine?.inflect?.("самый", {
            partOfSpeech: "adjective", case: grammaticalCase, number, gender, animate
          });
          const adjective = await root.morphologyEngine?.inflect?.(String(ordinal.value), {
            partOfSpeech: "adjective", case: grammaticalCase, number, gender, animate
          });
          if (!most || !adjective) return null;
          pieces.push(most, adjective);
        } else if (ordinal.kind === "numeral-superlative" && ordinal.value) {
          const parts = ordinal.numeral?.ordinalParts;
          const forms = ordinal.numeral?.ordinalForms;
          const ordinalForm = parts?.lemma
            ? await root.morphologyEngine?.inflect?.(parts.lemma, { partOfSpeech:"adjective", case:grammaticalCase, number, gender, animate })
            : forms?.[number === "plural" ? "plural" : gender]?.[grammaticalCase] || forms?.[grammaticalCase] || null;
          const most = await root.morphologyEngine?.inflect?.("самый", { partOfSpeech:"adjective", case:grammaticalCase, number, gender, animate });
          const adjective = await root.morphologyEngine?.inflect?.(String(ordinal.value), { partOfSpeech:"adjective", case:grammaticalCase, number, gender, animate });
          if (!ordinalForm || !most || !adjective) return null;
          pieces.push(...[parts?.prefix, ordinalForm, most, adjective].filter(Boolean));
        } else return null;
      }
      return pieces.join(" ");
    }
    const tables = {
      "этот": { singular: { masculine: { nominative: "этот", genitive: "этого", dative: "этому", accusative: animate ? "этого" : "этот", instrumental: "этим", prepositional: "этом" }, feminine: { nominative: "эта", genitive: "этой", dative: "этой", accusative: "эту", instrumental: "этой", prepositional: "этой" }, neuter: { nominative: "это", genitive: "этого", dative: "этому", accusative: "это", instrumental: "этим", prepositional: "этом" } }, plural: { all: { nominative: "эти", genitive: "этих", dative: "этим", accusative: animate ? "этих" : "эти", instrumental: "этими", prepositional: "этих" } } },
      "тот": { singular: { masculine: { nominative: "тот", genitive: "того", dative: "тому", accusative: animate ? "того" : "тот", instrumental: "тем", prepositional: "том" }, feminine: { nominative: "та", genitive: "той", dative: "той", accusative: "ту", instrumental: "той", prepositional: "той" }, neuter: { nominative: "то", genitive: "того", dative: "тому", accusative: "то", instrumental: "тем", prepositional: "том" } }, plural: { all: { nominative: "те", genitive: "тех", dative: "тем", accusative: animate ? "тех" : "те", instrumental: "теми", prepositional: "тех" } } },
      "мой": { singular: { masculine: { nominative: "мой", genitive: "моего", dative: "моему", accusative: animate ? "моего" : "мой", instrumental: "моим", prepositional: "моём" }, feminine: { nominative: "моя", genitive: "моей", dative: "моей", accusative: "мою", instrumental: "моей", prepositional: "моей" }, neuter: { nominative: "моё", genitive: "моего", dative: "моему", accusative: "моё", instrumental: "моим", prepositional: "моём" } }, plural: { all: { nominative: "мои", genitive: "моих", dative: "моим", accusative: animate ? "моих" : "мои", instrumental: "моими", prepositional: "моих" } } }
    };
    const fixed = tables[determiner?.lemma]?.[number]?.[number === "plural" ? "all" : gender]?.[grammaticalCase];
    if (fixed) return fixed;
    const supplied = determiner?.forms?.[number === "plural" ? "plural" : gender]?.[grammaticalCase] || determiner?.forms?.[grammaticalCase];
    if (supplied) return supplied;
    return determiner?.lemma ? await root.morphologyEngine?.inflect?.(determiner.lemma, { partOfSpeech: "adjective", case: grammaticalCase, number, gender, animate }) : null;
  }
  function mkN2(lemma, complement = { case: "genitive" }, lexical = {}) {
    const head = lemma?.category === "N" ? lemma : mkN(lemma, lexical);
    if (!head || !complement?.case) return null;
    return node("N2", {
      head,
      complement: Object.freeze({
        role: complement.role || "complement",
        case: validCase(complement.case),
        preposition: complement.preposition || null
      })
    });
  }

  function mkN3(lemma, firstComplement, secondComplement, lexical = {}) {
    const head = lemma?.category === "N" ? lemma : mkN(lemma, lexical);
    if (!head || !firstComplement?.case || !secondComplement?.case) return null;
    return node("N3", {
      head,
      complements: Object.freeze([firstComplement, secondComplement].map((item, index) => Object.freeze({
        role: item.role || (index ? "second" : "first"),
        case: validCase(item.case),
        preposition: item.preposition || null
      })))
    });
  }

  function mkComplN3(noun, firstNP, secondNP = null) {
    if (noun?.category !== "N3" || firstNP?.category !== "NP"
      || secondNP != null && secondNP.category !== "NP") return null;
    const firstComplement = Object.freeze({ frame: noun.complements[0], phrase: firstNP });
    if (secondNP) {
      return node("CN", {
        head: noun.head,
        modifiers: Object.freeze([]),
        relationalComplements: Object.freeze([
          firstComplement,
          Object.freeze({ frame: noun.complements[1], phrase: secondNP })
        ])
      });
    }
    return node("N2", {
      head: noun.head,
      complement: noun.complements[1],
      relationalComplements: Object.freeze([firstComplement])
    });
  }


  function mkUseN2(noun) {
    if (noun?.category !== "N2") return null;
    return node("CN", { head: noun.head, modifiers: Object.freeze([]), relationalComplements: Object.freeze([]), implicitRelationalFrame: noun.complement });
  }
  function mkUse2N3(noun) {
    if (noun?.category !== "N3") return null;
    return node("N2", { head: noun.head, complement: noun.complements[0], sourceN3: noun, omittedComplement: 1 });
  }
  function mkUse3N3(noun) {
    if (noun?.category !== "N3") return null;
    return node("N2", { head: noun.head, complement: noun.complements[1], sourceN3: noun, omittedComplement: 0 });
  }
  function mkAdjCN(adjectivePhrase, commonNoun) {
    if (adjectivePhrase?.category !== "AP" || commonNoun?.category !== "CN") return null;
    const adjectives = (adjectivePhrase.members || []).filter(item => item?.category === "A");
    if (adjectives.length !== (adjectivePhrase.members || []).length) return null;
    return node("CN", { ...commonNoun, modifiers: Object.freeze([...adjectives, ...(commonNoun.modifiers || [])]) });
  }
  function mkAdvCN(commonNoun, adverb) {
    if (commonNoun?.category !== "CN" || !["Adv", "PP"].includes(adverb?.category)) return null;
    return node("CN", { ...commonNoun, postModifiers: Object.freeze([...(commonNoun.postModifiers || []), adverb]) });
  }
  function mkSentCN(commonNoun, sentenceComplement) {
    if (commonNoun?.category !== "CN" || sentenceComplement?.category !== "S") return null;
    return node("CN", { ...commonNoun, sententialComplements: Object.freeze([...(commonNoun.sententialComplements || []), sentenceComplement]) });
  }
  function mkApposCN(commonNoun, apposition) {
    if (commonNoun?.category !== "CN" || apposition?.category !== "NP") return null;
    return node("CN", { ...commonNoun, appositions: Object.freeze([...(commonNoun.appositions || []), apposition]) });
  }
  function mkPossNP(commonNoun, possessor) {
    if (commonNoun?.category !== "CN" || possessor?.category !== "NP") return null;
    return node("CN", { ...commonNoun, relationalComplements: Object.freeze([...(commonNoun.relationalComplements || []), Object.freeze({ frame: { case: "genitive", role: "possessor" }, phrase: possessor })]) });
  }
  function mkPartNP(commonNoun, whole) {
    if (commonNoun?.category !== "CN" || whole?.category !== "NP") return null;
    return node("CN", { ...commonNoun, relationalComplements: Object.freeze([...(commonNoun.relationalComplements || []), Object.freeze({ frame: { case: "genitive", semanticCase: "partitive", role: "whole" }, phrase: whole })]) });
  }
  function mkMassNP(commonNoun) {
    if (commonNoun?.category !== "CN") return null;
    return mkNP(commonNoun, { number: "singular" });
  }
  function mkPredetNP(predeterminer, nounPhrase) {
    if (predeterminer?.category !== "Predet" || nounPhrase?.category !== "NP") return null;
    if (predeterminer.collective) {
      if (!nounPhrase.cn) return null;
      return node("NP", {
        ...nounPhrase, collectiveQuantifier: predeterminer,
        agreement: Object.freeze({ person: 3, number: "singular", gender: "neuter" }),
        animate: false
      });
    }
    return node("NP", { ...nounPhrase, predeterminers: Object.freeze([...(nounPhrase.predeterminers || []), predeterminer]) });
  }
  function mkAdvNP(nounPhrase, adverb) {
    if (nounPhrase?.category !== "NP" || !["Adv", "PP"].includes(adverb?.category)) return null;
    return node("NP", { ...nounPhrase, postModifiers: Object.freeze([...(nounPhrase.postModifiers || []), adverb]) });
  }
  function mkExtAdvNP(nounPhrase, adverb) {
    const result = mkAdvNP(nounPhrase, adverb);
    return result ? node("NP", { ...result, postModifiers: Object.freeze(result.postModifiers.map(item => Object.freeze({ ...item, extended: true }))) }) : null;
  }
  function mkPPartNP(nounPhrase, transitiveVerb, options = {}) {
    const sourceVerb = transitiveVerb?.category === "VP" ? transitiveVerb.verb : transitiveVerb;
    if (nounPhrase?.category !== "NP" || sourceVerb?.category !== "V2") return null;
    const participle = mkParticiple(transitiveVerb, { ...options, form: "passive-past", short: true, extended: false });
    if (!participle) return null;
    return node("NP", { ...nounPhrase, postModifiers: Object.freeze([...(nounPhrase.postModifiers || []), participle]) });
  }
  function mkRelNP(nounPhrase, relativeClause) {
    if (nounPhrase?.category !== "NP" || !["RCl", "RS"].includes(relativeClause?.category)) return null;
    return node("NP", { ...nounPhrase, relativeClauses: Object.freeze([...(nounPhrase.relativeClauses || []), relativeClause]) });
  }
  function mkCountNP(determiner, nounPhrase) {
    if (determiner?.category !== "Det" || nounPhrase?.category !== "NP") return null;
    return node("NP", { ...nounPhrase, countedBy: determiner, partitiveMarker: "из" });
  }
  function mkAdjDAP(dap, adjectivePhrase) {
    if (dap?.category !== "DAP" || adjectivePhrase?.category !== "AP") return null;
    return node("DAP", { ...dap, adjectivePhrase });
  }
  function mkDetDAP(determiner) {
    return determiner?.category === "Det" ? node("DAP", { determiner }) : null;
  }
  function mkQuantityNP(decimal, unit) {
    if (decimal?.category !== "Card" || unit?.category !== "MU") return null;
    return node("NP", { quantity: decimal, unit, grammaticalCase: "nominative", agreement: normalizeFeatures({ person: 3, number: "singular", gender: "masculine" }), animate: false });
  }
  function mkComplN2(noun, complementNP) {
    if (noun?.category !== "N2" || complementNP?.category !== "NP") return null;
    return node("CN", {
      head: noun.head,
      modifiers: Object.freeze([]),
      relationalComplements: Object.freeze([...(noun.relationalComplements || []), Object.freeze({
        frame: noun.complement,
        phrase: complementNP
      })])
    });
  }

  function mkRP() { return node("RP", { lemma: "который" }); }

  function mkRCl(subject, predicate, options = {}) {
    const kind = options.kind || "relative-subject";
    if (!["relative-subject", "relative-object", "relative-adverbial"].includes(kind) || predicate?.category !== "VP") return null;
    if (kind === "relative-subject" && subject !== null) return null;
    if (kind !== "relative-subject" && subject?.category !== "NP") return null;
    const complementIndex = Number.isInteger(options.complementIndex) ? options.complementIndex : -1;
    const gap=Number.isInteger(complementIndex)?predicate.complements[complementIndex]:null;
    const validRelativeGap=gap?.category==="RP"||(gap?.category==="PP"&&gap.phrase?.category==="RP");
    if(kind==="relative-object"&&(complementIndex<0||!validRelativeGap))return null;
    const adverb = normalize(options.adverb || "");
    const relativeAdverbs = new Set(["где", "куда", "откуда", "когда", "почему", "зачем", "как"]);
    if (kind === "relative-adverbial" && !relativeAdverbs.has(adverb)) return null;
    const antecedentType = options.antecedentType || "entity";
    if (!["entity", "place", "time", "reason", "manner"].includes(antecedentType)) return null;
    return node("RCl", {
      kind,subject:subject||null,predicate,complementIndex,
      adverb:kind==="relative-adverbial"?adverb:null,
      preposition:kind==="relative-object"?(options.preposition||null):null,
      antecedentType,
      relativeMarker:kind==="relative-adverbial"?adverb:"который"
    });
  }

  function mkRelCN(noun, relativeClause) {
    if (noun?.category !== "CN" || !["RCl", "RS"].includes(relativeClause?.category)) return null;
    return node("CN", { ...noun, relativeClauses: Object.freeze([...(noun.relativeClauses || []), relativeClause]) });
  }
  function mkParticiple(verb, options = {}) {
    const sourcePhrase = verb?.category === "VP" ? verb : null;
    const verbFrame = sourcePhrase?.verb || verb;
    const lexicalVerb = verbFrame?.category === "V" ? verbFrame : verbFrame?.verb?.category === "V" ? verbFrame.verb : null;
    const form = options.form || "active-present";
    const allowed = new Set(["active-present", "active-past", "passive-present", "passive-past"]);
    if (!lexicalVerb || !allowed.has(form)) return null;
    const frameComplements = verbFrame?.complements || [];
    const phraseComplements = sourcePhrase?.complements || [];
    const inheritedComplements = phraseComplements.filter((item, index) =>
      !(form.startsWith("passive") && frameComplements[index]?.case === "accusative")
    );
    const dependents = [...inheritedComplements, ...(options.dependents || [])];
    const adverbials = [...(sourcePhrase?.adverbials || []), ...(options.adverbials || [])];
    if (dependents.some(item => !["NP", "PP", "Adv"].includes(item?.category))
      || adverbials.some(item => !["Adv", "PP"].includes(item?.category))) return null;
    const lemma = normalize(options.lemma || lexicalVerb.participles?.[form] || "");
    const extended = options.extended ?? (dependents.length > 0 || adverbials.length > 0);
    return node("Participle", {
      lemma: lemma || null,
      sourceVerb: lexicalVerb.lemma,
      form,
      voice: form.startsWith("active") ? "active" : "passive",
      tense: form.endsWith("present") ? "present" : "past",
      reflexive: Boolean(options.reflexive ?? lexicalVerb.reflexive),
      dependents: Object.freeze(dependents.slice()),
      adverbials: Object.freeze(adverbials.slice()),
      extended: Boolean(extended),
      short: Boolean(options.short),
      features: normalizeFeatures({ voice: form.startsWith("active") ? "active" : "passive" })
    });
  }

  function mkModCN(noun, modifier) {
    if (noun?.category !== "CN" || !["AP", "PP", "Participle"].includes(modifier?.category)) return null;
    const attached = modifier.category === "Participle" && modifier.extended !== true
      && ((modifier.dependents || []).length > 0 || (modifier.adverbials || []).length > 0)
      ? Object.freeze({ ...modifier, extended: true }) : modifier;
    return node("CN", {
      ...noun,
      postModifiers: Object.freeze([...(noun.postModifiers || []), attached])
    });
  }

  function mkNP(source, options = {}) {
    if (source?.category === "PN") return mkUsePN(source);
    if (source?.category === "NP") {
      const grammaticalCase = validCase(options.grammaticalCase || source.grammaticalCase || "nominative");
      const inherited = mergeFeatures(source.features, source.agreement, options.features, options.agreement, {
        case: grammaticalCase,
        number: options.number,
        gender: options.gender,
        person: options.person
      });
      if (!inherited) return null;
      const agreement = mergeFeatures(source.agreement, inherited);
      if (!agreement) return null;
      return node("NP", {
        ...source,
        agreement,
        features: mergeFeatures(source.features, inherited, { case: grammaticalCase }),
        grammaticalCase,
        caseExplicit: options.grammaticalCase != null ? true : Boolean(source.caseExplicit),
        animate: options.animate ?? source.animate ?? (inherited.animacy ? inherited.animacy === "animate" : false)
      });
    }
    const pronoun = source?.category === "Pron" ? source : null;
    const cn = source?.category === "CN" ? source : null;
    const head = cn?.head || null;
    const suppliedFeatures = mergeFeatures(source?.features, source?.agreement, options.features, options.agreement, {
      case: options.grammaticalCase || source?.grammaticalCase,
      number: options.number,
      gender: options.gender,
      person: options.person
    });
    if (!suppliedFeatures) return null;
    const agreement = suppliedFeatures;
    const number = agreement.number || source?.agreement?.number || source?.determiner?.agreement?.number || source?.numeral?.number || source?.number || "singular";
    return node("NP", {
      cn,
      pronoun,
      parts: Array.isArray(source?.parts) ? source.parts : null,
      text: typeof source === "string" ? source : (typeof source?.text === "string" ? source.text : null),
      grammaticalCase: validCase(options.grammaticalCase || source?.grammaticalCase || "nominative"),
      caseExplicit: Boolean(options.grammaticalCase || source?.grammaticalCase || options.features?.case || options.agreement?.case),
      agreement: mergeFeatures(agreement, {
        person: agreement.person || pronoun?.person || 3,
        number: pronoun?.number || number,
        gender: agreement.gender || pronoun?.gender || head?.gender || source?.gender || "masculine"
      }),
      features: mergeFeatures(agreement, { case: options.grammaticalCase || source?.grammaticalCase }),
      animate: options.animate ?? source?.animate ?? (agreement.animacy ? agreement.animacy === "animate" : head?.animacy === "animate")
    });
  }

  function mkConjNP(phrases, conjunction = "и") {
    phrases=coordinationMembers(phrases,"NP"); const spec=normalizeCoordinationConjunction(conjunction);
    if(!Array.isArray(phrases)||phrases.length<2||phrases.some(item=>item?.category!=="NP")||!validCoordination(spec)||phrases.some(item=>item.grammaticalCase!==phrases[0].grammaticalCase))return null;
    const person=Math.min(...phrases.map(item=>Number(item.agreement?.person||3))),disjunctive=spec.text==="или"||spec.kind==="either7or_DConj";
    const agreement=disjunctive?{...(phrases[phrases.length-1].agreement||{})}:mergeFeatures({person,number:"plural"},{gender:phrases.every(item=>item.agreement?.gender==="feminine")?"feminine":"masculine"});
    return node("NP",{members:Object.freeze(phrases.slice()),conjunction:spec,grammaticalCase:phrases[0].grammaticalCase,agreement,animate:phrases.every(item=>item.animate)});
  }


  const STRUCTURAL_WORDS = Object.freeze({
    above_Prep:["Prep","над","instrumental"], after_Prep:["Prep","после","genitive"], before_Prep:["Prep","перед","instrumental"], behind_Prep:["Prep","за","instrumental"], between_Prep:["Prep","между","instrumental"], by8agent_Prep:["Prep","","instrumental"], by8means_Prep:["Prep","с помощью","genitive"], during_Prep:["Prep","в течение","genitive"], except_Prep:["Prep","за исключением","genitive"], for_Prep:["Prep","для","genitive"], from_Prep:["Prep","от","genitive"], in8front_Prep:["Prep","перед","instrumental"], in_Prep:["Prep","в","prepositional"], on_Prep:["Prep","на","prepositional"], part_Prep:["Prep","из","genitive"], possess_Prep:["Prep","у","genitive"], through_Prep:["Prep","через","accusative"], to_Prep:["Prep","к","dative"], under_Prep:["Prep","под","instrumental"], with_Prep:["Prep","с","instrumental"], without_Prep:["Prep","без","genitive"],
    everywhere_Adv:["Adv","везде"], here_Adv:["Adv","здесь"], here7to_Adv:["Adv","сюда"], here7from_Adv:["Adv","отсюда"], somewhere_Adv:["Adv","где-нибудь"], there_Adv:["Adv","там"], there7to_Adv:["Adv","туда"], there7from_Adv:["Adv","оттуда"],
    almost_AdA:["AdA","почти"], quite_AdA:["AdA","довольно"], so_AdA:["AdA","так"], too_AdA:["AdA","слишком"], very_AdA:["AdA","очень"], always_AdV:["AdV","всегда"], almost_AdN:["AdN","почти"], at_least_AdN:["AdN","по меньшей мере"], at_most_AdN:["AdN","самое большее"],
    although_Subj:["Subj","хотя"], because_Subj:["Subj","потому что"], if_Subj:["Subj","если"], that_Subj:["Subj","что"], when_Subj:["Subj","когда"],
    how_IAdv:["IAdv","как"], how8much_IAdv:["IAdv","сколько"], when_IAdv:["IAdv","когда"], where_IAdv:["IAdv","где"], why_IAdv:["IAdv","почему"],
    but_PConj:["PConj","но"], otherwise_PConj:["PConj","иначе"], therefore_PConj:["PConj","следовательно"], please_Voc:["Voc","пожалуйста"], yes_Utt:["Utt","да"], no_Utt:["Utt","нет"], language_title_Utt:["Utt","русский"], all_Predet:["Predet","весь"], only_Predet:["Predet","только"], most_Predet:["Predet","большинство"], not_Predet:["Predet","не"], every_Det:["Det","каждый"], few_Det:["Det","немногие"], many_Det:["Det","многие"], much_Det:["Det","много"], someSg_Det:["Det","некоторый"], somePl_Det:["Det","некоторые"], everybody_NP:["NP","все"], everything_NP:["NP","всё"], somebody_NP:["NP","кто-то"], something_NP:["NP","что-то"], nobody_NP:["NP","никто"], nothing_NP:["NP","ничто"], quite_Adv:["Adv","довольно"], less_CAdv:["CAdv","менее"], more_CAdv:["CAdv","более"], as_CAdv:["CAdv","так же"], this_Quant:["Quant","этот"], that_Quant:["Quant","тот"], no_Quant:["Quant","никакой"], which_IQuant:["IQuant","который"], how8many_IDet:["IDet","сколько"], and_Conj:["Conj","и"], or_Conj:["Conj","или"], both7and_DConj:["DConj","как…так и"], either7or_DConj:["DConj","либо…либо"], if_then_Conj:["Conj","если…то"], must_VV:["VV","должен"], can_VV:["VV","мочь"], can8know_VV:["VV","уметь"], want_VV:["VV","хотеть"], have_V2:["V2","иметь"]
  });
  const STRUCTURAL_PRONOUNS = Object.freeze({i_Pron:"я",we_Pron:"мы",youSg_Pron:"ты",youPl_Pron:"вы",youPol_Pron:"вы",he_Pron:"он",she_Pron:"она",it_Pron:"оно",they_Pron:"они"});
  const STRUCTURAL_IP = Object.freeze({whatSg_IP:["что","singular","neuter"],whatPl_IP:["что","plural","neuter"],whoSg_IP:["кто","singular","masculine"],whoPl_IP:["кто","plural","masculine"]});
  function mkStructuralWord(name) {
    if (STRUCTURAL_PRONOUNS[name]) return mkPron(STRUCTURAL_PRONOUNS[name]);
    if (STRUCTURAL_IP[name]) { const [lemma,number,gender]=STRUCTURAL_IP[name]; return node("IP",{lemma,grammaticalCase:"nominative",agreement:Object.freeze({person:3,number,gender}),animate:lemma==="кто"}); }
    const entry=STRUCTURAL_WORDS[name]; if(!entry)return null;
    const [category,text,grammaticalCase]=entry;
    if(category==="Prep")return text?mkPrep(text,grammaticalCase):node("Prep",{text:"",grammaticalCase});
    if(category==="Adv")return mkAdv(text);
    if(category==="AdV")return mkAdV(text);
    if (category === "Conj") {
      const pair = text.split("…");
      return node("Conj", {
        text, s1: pair.length > 1 ? pair[0] : "",
        s2: pair.length > 1 ? pair[1] : text,
        number: name === "or_Conj" ? "singular" : "plural",
        correlative: pair.length > 1, kind: name
      });
    }
    if (category === "DConj") {
      const pair = text.split("…");
      return node("DConj", { text, first: pair[0] || text, second: pair[1] || "", correlative: true, kind: name });
    }
    if(["AdA","AdN","Subj","IAdv","PConj","Voc"].includes(category))return node(category,{text});
    if(category==="Utt")return node("Utt",{sourceCategory:"Interj",value:node("Interj",{text})});
    if(category==="Predet"){
      if(name==="only_Predet"||name==="not_Predet")return node("Predet",{lemma:text,fixed:true});
      if(name==="most_Predet")return node("Predet",{lemma:"большинство",collective:true});
      if(name==="all_Predet")return node("Predet",{lemma:text,forms:{
        singular:{
          masculine:{nominative:"весь",genitive:"всего",dative:"всему",accusative:{animate:"всего",inanimate:"весь"},instrumental:"всем",prepositional:"всём"},
          feminine:{nominative:"вся",genitive:"всей",dative:"всей",accusative:"всю",instrumental:"всей",prepositional:"всей"},
          neuter:{nominative:"всё",genitive:"всего",dative:"всему",accusative:"всё",instrumental:"всем",prepositional:"всём"}
        },
        plural:{all:{nominative:"все",genitive:"всех",dative:"всем",accusative:{animate:"всех",inanimate:"все"},instrumental:"всеми",prepositional:"всех"}}
      }});
      return mkPredet(text);
    }
    if(category==="Det")return mkDet(name==="somePl_Det"?"некоторый":name==="few_Det"?"немногий":name==="many_Det"?"многий":text,{number:name==="somePl_Det"?"plural":null});
    if(category==="Quant")return mkQuant(text);
    if(category==="NP"){
      const features={everybody_NP:{number:"plural",gender:"masculine",animate:true},everything_NP:{number:"singular",gender:"neuter",animate:false},somebody_NP:{number:"singular",gender:"masculine",animate:true},something_NP:{number:"singular",gender:"neuter",animate:false},nobody_NP:{number:"singular",gender:"masculine",animate:true},nothing_NP:{number:"singular",gender:"neuter",animate:false}}[name]||{number:"singular",gender:"masculine",animate:false};
      const forms={
        everybody_NP:{nominative:"все",genitive:"всех",dative:"всем",accusative:"всех",instrumental:"всеми",prepositional:"всех"},
        everything_NP:{nominative:"всё",genitive:"всего",dative:"всему",accusative:"всё",instrumental:"всем",prepositional:"всём"},
        somebody_NP:{nominative:"кто-то",genitive:"кого-то",dative:"кому-то",accusative:"кого-то",instrumental:"кем-то",prepositional:"ком-то"},
        something_NP:{nominative:"что-то",genitive:"чего-то",dative:"чему-то",accusative:"что-то",instrumental:"чем-то",prepositional:"чём-то"},
        nobody_NP:{nominative:"никто",genitive:"кого",dative:"кому",accusative:"кого",instrumental:"кем",prepositional:"ком"},
        nothing_NP:{nominative:"ничто",genitive:"чего",dative:"чему",accusative:"ничто",instrumental:"чем",prepositional:"чём"}
      }[name];
      return node("NP",{text,lexicalForms:Object.freeze(forms),negativePolarity:name==="nobody_NP"||name==="nothing_NP",grammaticalCase:"nominative",caseExplicit:false,agreement:Object.freeze({person:3,...features}),animate:features.animate});
    }
    if(category==="CAdv")return node("CAdv",{text,preposition:name==="as_CAdv"?"как и":"чем"});
    if(category==="Conj"){const pair=text.split("…");return node("Conj",{text:pair[0],second:pair[1]||null,agreement:pair[0]==="и"?"plural":"singular"});}
    if(category==="DConj")return node("DConj",{first:text.split("…")[0],second:text.split("…")[1],distributive:true});
    if(category==="IQuant")return mkIQuant(text);
    if(category==="IDet")return node("IDet",{quantifier:mkIQuant("сколько"),numeral:mkNumPl(),surface:text});
    if (name === "must_VV") {
      return node("VV", {
        verb: mkV("быть"),
        complements: Object.freeze([{ category: "VP", role: "modal-complement" }]),
        modalLemma: "должный"
      });
    }
    if(category==="VV")return mkVV(text);
    if(category==="V2")return mkV2(text);
    return null;
  }

  const PREPOSITION_GOVERNMENT = Object.freeze({
    "в":["accusative","prepositional"],"во":["accusative","prepositional"],
    "на":["accusative","prepositional"],
    "с":["genitive","instrumental"],"со":["genitive","instrumental"],
    "за":["accusative","instrumental"],"под":["accusative","instrumental"],
    "над":["instrumental"],"перед":["instrumental"],"передо":["instrumental"],"между":["instrumental"],
    "к":["dative"],"ко":["dative"],"благодаря":["dative"],"согласно":["dative"],"вопреки":["dative"],"навстречу":["dative"],
    "из":["genitive"],"изо":["genitive"],"от":["genitive"],"ото":["genitive"],"до":["genitive"],"без":["genitive"],"безо":["genitive"],"для":["genitive"],"у":["genitive"],"около":["genitive"],"вокруг":["genitive"],"вдоль":["genitive"],"среди":["genitive"],"после":["genitive"],"ради":["genitive"],"в течение":["genitive"],"за исключением":["genitive"],"с помощью":["genitive"],"посредством":["genitive"],"ввиду":["genitive"],"вследствие":["genitive"],"вместо":["genitive"],"взамен":["genitive"],"из-за":["genitive"],"из-под":["genitive"],"поперёк":["genitive"],"сверх":["genitive"],"вне":["genitive"],"внутри":["genitive"],
    "через":["accusative"],"про":["accusative"],"несмотря на":["accusative"],
    "по":["dative","prepositional"],"при":["prepositional"],"о":["prepositional"],"об":["prepositional"],"обо":["accusative","prepositional"]
  });
  function getPrepositionCases(text) {
    const cases=PREPOSITION_GOVERNMENT[normalize(text)];
    return cases?Object.freeze(cases.slice()):null;
  }

  function mkPrep(text, grammaticalCase) {
    if (!text) return null;
    const normalized=normalize(text), allowed=PREPOSITION_GOVERNMENT[normalized]||null;
    let selected=grammaticalCase;
    if(selected==null){
      if(!allowed||allowed.length!==1)return null;
      selected=allowed[0];
    } else selected=validCase(selected);
    if(allowed&&!allowed.includes(selected))return null;
    return node("Prep", { text: String(text), grammaticalCase:selected, allowedCases:allowed?Object.freeze(allowed.slice()):null });
  }

  function mkPP(preposition, phrase) {
    if (preposition?.category !== "Prep" || phrase?.category !== "NP") return null;
    return node("PP", { preposition, phrase });
  }

  function inflectPronounAfterPreposition(np, phrase, grammaticalCase) {
    const lemma = np?.pronoun?.lemma;
    const forms = {
      он: { genitive: "него", accusative: "него", dative: "нему", instrumental: "ним", prepositional: "нём" },
      она: { genitive: "неё", accusative: "неё", dative: "ней", instrumental: "нею", prepositional: "ней" },
      оно: { genitive: "него", accusative: "него", dative: "нему", instrumental: "ним", prepositional: "нём" },
      они: { genitive: "них", accusative: "них", dative: "ним", instrumental: "ними", prepositional: "них" }
    };
    return forms[lemma]?.[grammaticalCase] || phrase;
  }
  function selectPrepositionForm(preposition, governedPhrase) {
    const variants = {
      "с": [/^(?:мной|мною|всеми|всех|всей|всем|вторника|льдом|льда|рта|дня|сна)(?:\s|$)/u, "со"],
      "к": [/^мне(?:\s|$)/u, "ко"],
      "в": [/^(?:мне|всех|всем|всё|вторник)(?:\s|$)/u, "во"],
      "из": [/^(?:всех|всего|всей)(?:\s|$)/u, "изо"],
      "под": [/^(?:мной|мною|льдом|льда)(?:\s|$)/u, "подо"],
      "над": [/^(?:мной|мною)(?:\s|$)/u, "надо"],
      "от": [/^всех(?:\s|$)/u, "ото"],
      "перед": [/^(?:мной|мною)(?:\s|$)/u, "передо"],
      "без": [/^всех(?:\s|$)/u, "безо"]
    };
    const rule = variants[preposition];
    if(rule&&rule[0].test(governedPhrase))return rule[1];
    if(preposition==="о"){
      if(/^(?:мне|всём|всех)(?:\s|$)/u.test(governedPhrase))return "обо";
      if(/^[аеёиоуыэюя]/u.test(normalize(governedPhrase)))return "об";
    }
    return preposition;
  }
  async function realizePP(pp) {
    if (pp?.category !== "PP") return null;
    const grammaticalCase = pp.preposition.grammaticalCase;
    const phrase = await realizeNP(pp.phrase, grammaticalCase);
    const governed = phrase ? inflectPronounAfterPreposition(pp.phrase, phrase, grammaticalCase) : null;
    if (!governed) return null;
    const preposition = selectPrepositionForm(pp.preposition.text, governed);
    return [pp.phrase?.negativePolarity ? "ни" : "", preposition, governed].filter(Boolean).join(" ");
  }

  function mkInterj(text) {
    if (!text) return null;
    return node("Interj", { text: String(text) });
  }

  function mkAdv(text) {
    if (!text) return null;
    return node("Adv", { text: String(text) });
  }

  function mkAdV(text) {
    if (!text) return null;
    return node("AdV", { text: String(text) });
  }

  const SUBORDINATORS = new Set([
    "когда", "пока", "прежде чем", "перед тем как", "до того как",
    "после того как", "как только", "едва", "в то время как",
    "потому что", "так как", "поскольку", "ибо", "если", "если бы", "хотя",
    "несмотря на то что", "пусть", "пускай", "чтобы", "для того чтобы",
    "как будто", "будто", "словно", "так что", "настолько что", "столько что",
    "до такой степени что"
  ]);
  const COMPARISON_RELATIONS = Object.freeze({
    "как будто": "similative",
    "будто": "similative",
    "словно": "similative"
  });
  const RESULT_RELATIONS = Object.freeze({
    "так что": "result",
    "настолько что": "degree-result",
    "столько что": "degree-result",
    "до такой степени что": "degree-result"
  });
  function resolveComparisonRelation(conjunction) {
    return COMPARISON_RELATIONS[normalize(conjunction)] || null;
  }
  function resolveResultRelation(conjunction) {
    return RESULT_RELATIONS[normalize(conjunction)] || null;
  }
  function interpretComparisonResultClause(adverbial, matrixFeatures) {
    if (adverbial?.category !== "AdvCl") return adverbial;
    const subordinateFeatures = adverbial.sentence?.clause?.features || {};
    if (adverbial.comparisonRelation) {
      return Object.freeze({
        ...adverbial,
        comparisonInterpretation: Object.freeze({
          relation: adverbial.comparisonRelation,
          marker: adverbial.conjunction,
          scope: "subordinate-to-matrix-proposition",
          matrixTense: matrixFeatures?.tense || "unknown",
          subordinateTense: subordinateFeatures.tense || "unknown",
          factuality: "not-inferred",
          comparisonBasis: "unspecified"
        })
      });
    }
    if (adverbial.resultRelation) {
      return Object.freeze({
        ...adverbial,
        resultInterpretation: Object.freeze({
          relation: adverbial.resultRelation,
          marker: adverbial.conjunction,
          scope: "matrix-event-to-subordinate-result",
          matrixTense: matrixFeatures?.tense || "unknown",
          subordinateTense: subordinateFeatures.tense || "unknown",
          degreeSource: adverbial.resultRelation === "degree-result" ? "explicit-marker" : "not-specified",
          causality: "result-link-not-causal-proof"
        })
      });
    }
    return adverbial;
  }

  const TEMPORAL_RELATIONS = Object.freeze({
    "когда": "overlap",
    "пока": "simultaneous",
    "прежде чем": "posterior",
    "перед тем как": "posterior",
    "до того как": "posterior",
    "после того как": "anterior",
    "как только": "anterior",
    "едва": "anterior",
    "в то время как": "simultaneous"
  });
  function resolveTemporalRelation(conjunction, explicitRelation = null) {
    if (explicitRelation != null) {
      return ["simultaneous", "anterior", "posterior", "overlap"].includes(explicitRelation)
        ? explicitRelation : null;
    }
    return TEMPORAL_RELATIONS[normalize(conjunction)] || null;
  }
  function mkAdvCl(conjunction, sentence, options = {}) {
    const marker=normalize(conjunction);
    if(!SUBORDINATORS.has(marker)||sentence?.category!=="S")return null;
    const temporalRelation=resolveTemporalRelation(marker,options.temporalRelation);
    if(options.temporalRelation!=null&&!temporalRelation)return null;
    const conditionType=resolveConditionalType(marker,options.conditionType);
    if(options.conditionType!=null&&!conditionType)return null;
    let subordinate=sentence;
    if(conditionType&&conditionType!=="open"&&sentence.clause){
      const clause=sentence.clause;
      const predicate=clause.predicate?{...clause.predicate,features:{...(clause.predicate.features||{}),tense:"past",mood:"indicative"}}:null;
      subordinate=node("S",{...sentence,clause:{...clause,...(predicate?{predicate}:{}),features:{...(clause.features||{}),tense:"past",mood:"indicative"}},features:{...(sentence.features||{}),tense:"past",mood:"indicative"}});
    }
    return node("AdvCl",{
      conjunction:marker,sentence:subordinate,temporalRelation,
      temporalRelationSource:options.temporalRelation?"explicit":temporalRelation?"conjunction":null,
      temporalScope:temporalRelation?"subordinate-to-matrix-event":null,
      conditionType,conditionTypeSource:options.conditionType?"explicit":conditionType?"conjunction":null,
      discourseRelation:resolveDiscourseRelation(marker),
      discourseRelationSource:resolveDiscourseRelation(marker)?"conjunction-inventory":null,
      clauseRelation:resolveClauseRelation(marker,"adverbial"),
      clauseRelationSource:resolveClauseRelation(marker,"adverbial")?"conjunction-inventory":null,
      comparisonRelation:resolveComparisonRelation(marker),resultRelation:resolveResultRelation(marker)
    });
  }

  function mkGerund(verb, options = {}) {
    const sourcePhrase = verb?.category === "VP" ? verb : null;
    const verbFrame = sourcePhrase?.verb || verb;
    const lexicalVerb = verbFrame?.category === "V" ? verbFrame : verbFrame?.verb?.category === "V" ? verbFrame.verb : null;
    const form = options.form || (lexicalVerb?.aspect === "perfective" ? "perfective" : lexicalVerb?.aspect === "imperfective" ? "imperfective" : null);
    if (!lexicalVerb || !["perfective", "imperfective"].includes(form)) return null;
    const dependents = [...(sourcePhrase?.complements || []), ...(options.dependents || [])];
    const adverbials = [...(sourcePhrase?.adverbials || []), ...(options.adverbials || [])];
    if (dependents.some(item => !["NP", "PP", "Adv"].includes(item?.category))
      || adverbials.some(item => !["Adv", "PP"].includes(item?.category))) return null;
    const lemma = normalize(options.lemma || lexicalVerb.gerunds?.[form] || "");
    return node("Gerund", {
      lemma: lemma || null,
      sourceVerb: lexicalVerb.lemma,
      aspect: form,
      temporalRelation: form === "perfective" ? "anterior" : "simultaneous",
      reflexive: Boolean(options.reflexive ?? lexicalVerb.reflexive),
      dependents: Object.freeze(dependents.slice()),
      adverbials: Object.freeze(adverbials.slice()),
      subjectControl: options.subjectControl || "matrix-subject",
      controllerSubject: options.controllerSubject?.category === "NP" ? options.controllerSubject : null
    });
  }

  function mkV(lemma, options = {}) {
    if (!lemma) return null;
    const features = normalizeFeatures({
      aspect: options.aspect || "unknown",
      voice: options.voice || "active",
      ...(options.features || {})
    });
    if (!features) return null;
    return node("V", {
      lemma: normalize(lemma),
      aspect: features.aspect,
      voice: features.voice,
      features,
      reflexive: options.reflexive ?? /ся$|сь$/u.test(normalize(lemma)),
      participles: options.participles && typeof options.participles === "object" ? Object.freeze({ ...options.participles }) : null
    });
  }

  function mkVV(verb, complement = { category: "VP" }) {
    const base = typeof verb === "string" ? mkV(verb) : verb;
    if (!base || complement?.category !== "VP") return null;
    return node("VV", { verb: base, complements: Object.freeze([{ category: "VP", role: complement.role || "verb-complement" }]) });
  }

  function mkVS(verb, complement = { category: "S", conjunction: "что" }) {
    const base = typeof verb === "string" ? mkV(verb) : verb;
    const conjunction = normalize(complement?.conjunction || "что");
    if (!base || complement?.category !== "S" || !["что", "как", "чтобы"].includes(conjunction)) return null;
    return node("VS", { verb: base, complements: Object.freeze([{
      category: "S", role: complement.role || "clause-complement",
      conjunction, clauseRelation: resolveClauseRelation(conjunction, "complement")
    }]) });
  }

  function mkVerbComplementType(category, verb, complements) {
    const base = typeof verb === "string" ? mkV(verb) : verb;
    if (!base || !Array.isArray(complements)) return null;
    return node(category, { verb: base, complements: Object.freeze(complements.map(item => Object.freeze({ ...item }))) });
  }

  // Impersonal possibility is distinct from personal ability (can_VV).
  // Negation belongs to the modal, not to the embedded action.
  function mkModalVP(modal, complement, options = {}) {
    if (!["можно", "нельзя"].includes(modal) || complement?.category !== "VP") return null;
    if (complement.features?.polarity === "negative") return null;
    return node("VP", {
      impersonalModal: modal,
      complements: Object.freeze([complement]),
      adverbials: Object.freeze([]),
      postModifiers: Object.freeze([]),
      features: Object.freeze({ tense: "present", mood: "indicative", polarity: "positive", ...options.features })
    });
  }


  function mkComplVV(verb, vp) {
    if (vp?.category !== "VP") return null;
    const phrase = mkVP(verb, [vp]);
    return phrase && verb?.modalLemma ? node("VP", { ...phrase, modalLemma: verb.modalLemma }) : phrase;
  }
  function mkComplVS(verb, sentence) { return mkVP(verb, [sentence]); }
  function mkComplVQ(verb, question) { return mkVP(verb, [question]); }
  function mkComplVA(verb, ap) { return mkVP(verb, [ap]); }
  function mkVQ(verb, complement = { category: "QS" }) {
    return mkVerbComplementType("VQ", verb, [{ category: "QS", role: "question-complement", ...complement }]);
  }
  function mkV2Q(verb, object = { case: "accusative" }, question = { category: "QS" }) {
    return mkVerbComplementType("V2Q", verb, [{ ...object, category: "NP" }, { ...question, category: "QS", role: "question-complement" }]);
  }
  function insertSlashComplement(slash, phrase) {
    if (slash?.category !== "VPSlash" || !phrase) return null;
    const expected = slash.gap?.category || "NP";
    if (expected === "NP" ? !["NP", "IP", "RP"].includes(phrase.category) : phrase.category !== expected) return null;
    const index = Number.isInteger(slash.gapIndex) ? slash.gapIndex : slash.slashKind === "second-object" ? slash.complements.length : 0;
    if (index < 0 || index > slash.complements.length) return null;
    const complements = slash.complements.slice();
    complements.splice(index, 0, phrase);
    return { complements, index };
  }
  function mkSlashV2a(verb) {
    if (verb?.category !== "V2") return null;
    return node("VPSlash", { verb, gap: Object.freeze({ ...verb.complements[0], category: "NP" }), complements: Object.freeze([]), gapIndex: 0, slashKind: "object" });
  }
  function mkSlash2V3(verb, insertedNP) {
    if (verb?.category !== "V3" || insertedNP?.category !== "NP" || !verb.complements?.[1]) return null;
    // GF Slash2V3 inserts the first object and leaves the second object as the gap.
    return node("VPSlash", { verb, gap: Object.freeze({ ...verb.complements[1], category: "NP" }), complements: Object.freeze([insertedNP]), gapIndex: 1, slashKind: "second-object" });
  }
  function mkSlash3V3(verb, insertedNP) {
    if (verb?.category !== "V3" || insertedNP?.category !== "NP" || !verb.complements?.[0]) return null;
    // GF Slash3V3 inserts the second object and leaves the first object as the gap.
    return node("VPSlash", { verb, gap: Object.freeze({ ...verb.complements[0], category: "NP" }), complements: Object.freeze([insertedNP]), gapIndex: 0, slashKind: "first-object" });
  }
  function mkSlashV2V(verb, vp) {
    if (verb?.category !== "V2V" || vp?.category !== "VP") return null;
    return node("VPSlash", { verb, gap: Object.freeze({ ...verb.complements[0] }), complements: Object.freeze([vp]), gapIndex: 0, slashKind: "object-before-infinitive" });
  }
  function mkSlashV2S(verb, sentence) {
    if (verb?.category !== "V2S" || sentence?.category !== "S") return null;
    return node("VPSlash", { verb, gap: Object.freeze({ ...verb.complements[0] }), complements: Object.freeze([sentence]), gapIndex: 0, slashKind: "object-before-clause" });
  }
  function mkSlashV2Q(verb, question) {
    if (verb?.category !== "V2Q" || question?.category !== "QS") return null;
    return node("VPSlash", { verb, gap: Object.freeze({ ...verb.complements[0] }), complements: Object.freeze([question]), gapIndex: 0, slashKind: "object-before-question" });
  }
  function mkSlashV2A(verb, ap) {
    if (verb?.category !== "V2A" || ap?.category !== "AP") return null;
    return node("VPSlash", { verb, gap: Object.freeze({ ...verb.complements[0] }), complements: Object.freeze([ap]), gapIndex: 0, slashKind: "object-before-predicative" });
  }
  function mkSlashVV(verb, slash) {
    if (verb?.category !== "VV" || slash?.category !== "VPSlash") return null;
    return node("VPSlash", { ...slash, verb, embeddedSlash: slash, complements: Object.freeze([]), slashKind: "modal-" + slash.slashKind });
  }
  function mkVPSlashPrep(vp, prep) {
    if (vp?.category !== "VP" || prep?.category !== "Prep") return null;
    const gapIndex = (vp.verb.complements || []).findIndex((frame, index) => {
      const phrase = vp.complements[index];
      const expected=(Array.isArray(frame.preposition)?frame.preposition:[frame.preposition]).filter(Boolean).map(normalize);
      const actual=normalize(prep.text);
      const allomorph=expected.includes("в")&&actual==="во"
        ||expected.includes("с")&&actual==="со"
        ||expected.includes("о")&&actual==="об";
      return (frame.category || "NP") === "NP"
        && (expected.includes(actual)||allomorph)
        && frame.case === prep.grammaticalCase
        && phrase?.category === "NP"
        && (!phrase.caseExplicit || phrase.grammaticalCase === frame.case);
    });
    if (gapIndex < 0) return null;
    const frame = vp.verb.complements[gapIndex];
    return node("VPSlash", {
      verb: vp.verb,
      gap: Object.freeze({ category: "NP", case: frame.case, preposition: frame.preposition }),
      complements: Object.freeze(vp.complements.filter((_, index) => index !== gapIndex)),
      gapIndex,
      adverbials: vp.adverbials,
      features: vp.features,
      slashKind: "prepositional"
    });
  }
  function mkComplSlash(slash, phrase) {
    if (slash?.category !== "VPSlash" || !phrase) return null;
    const verb = slash.verb;
    if (verb?.category === "V2V" && slash.slashKind === "v2v-embedded-object") {
      const completed = mkComplSlash(slash.embeddedSlash, phrase);
      return completed ? mkVP(verb, [...(slash.complements || []), completed], {
        adverbials: slash.adverbials || [],
        features: slash.features || {}
      }) : null;
    }
    if (verb?.category === "VV") {
      const completed = mkComplSlash(slash.embeddedSlash, phrase);
      return completed ? mkVP(verb, [completed], { adverbials: slash.adverbials || [], features: slash.features || {} }) : null;
    }
    const inserted = insertSlashComplement(slash, phrase);
    return inserted ? mkVP(verb, inserted.complements, {
      adverbials: slash.adverbials || [],
      features: slash.features || {}
    }) : null;
  }
  function mkSlashV2VNP(verb, object, slash) {
    if (verb?.category !== "V2V" || object?.category !== "NP" || slash?.category !== "VPSlash") return null;
    return node("VPSlash", {
      verb, gap: slash.gap,
      complements: Object.freeze([object]),
      gapIndex: 1,
      embeddedSlash: slash,
      slashKind: "v2v-embedded-object",
      adverbials: slash.adverbials || [],
      features: slash.features || {}
    });
  }
  function mkVA(verb) { return mkVerbComplementType("VA", verb, [{ category: "AP", case: "instrumental", role: "predicative" }]); }
  function mkV2V(verb, object = { case: "accusative" }) { return mkVerbComplementType("V2V", verb, [{ ...object, category: "NP" }, { category: "VP", role: "verb-complement" }]); }
  function mkV2S(verb, object = { case: "accusative" }, clause = { conjunction: "что" }) { return mkVerbComplementType("V2S", verb, [{ ...object, category: "NP" }, { ...clause, category: "S", role: "clause-complement" }]); }
  function mkV2A(verb, object = { case: "accusative" }) { return mkVerbComplementType("V2A", verb, [{ ...object, category: "NP" }, { category: "AP", case: "instrumental", role: "predicative" }]); }
  function mkV2(verb, complement = { case: "accusative" }) {
    const base = typeof verb === "string" ? mkV(verb) : verb;
    if (!base || !complement?.case) return null;
    return node("V2", {
      verb: base,
      complements: Object.freeze([{ role: complement.role || "object", case: validCase(complement.case), preposition: complement.preposition || null }])
    });
  }

  function mkV3(verb, firstComplement, secondComplement) {
    const base = typeof verb === "string" ? mkV(verb) : verb;
    if (!base || !firstComplement?.case || !secondComplement?.case) return null;
    return node("V3", {
      verb: base,
      complements: Object.freeze([
        { role: firstComplement.role || "first", case: validCase(firstComplement.case), preposition: firstComplement.preposition || null },
        { role: secondComplement.role || "second", case: validCase(secondComplement.case), preposition: secondComplement.preposition || null }
      ])
    });
  }

  async function getVerb(lemma) {
    const { verbs } = await loadValencyLexicon();
    const entry = verbs.get(normalize(lemma));
    if (!entry) return null;
    const base = mkV(entry.lemma, entry);
    if (entry.category === "V") return base;
    if (entry.category === "V2") return mkV2(base, entry.complements[0]);
    if (entry.category === "V3") return mkV3(base, entry.complements[0], entry.complements[1]);
    return mkVerbComplementType(entry.category, base, entry.complements);
  }

  function interpretTemporalClause(adverbial, matrixFeatures) {
    if (adverbial?.category !== "AdvCl" || !adverbial.temporalRelation) return adverbial;
    const subordinateFeatures = adverbial.sentence?.clause?.features || {};
    const relation = adverbial.temporalRelation;
    return Object.freeze({
      ...adverbial,
      temporalInterpretation: Object.freeze({
        relation, source: adverbial.temporalRelationSource || null,
        matrixTense: matrixFeatures?.tense || null,
        subordinateTense: subordinateFeatures.tense || null,
        matrixAspect: matrixFeatures?.aspect || null,
        subordinateAspect: subordinateFeatures.aspect || null,
        ordering: relation === "anterior" ? "subordinate-before-matrix"
          : relation === "posterior" ? "subordinate-after-matrix"
            : relation === "simultaneous" ? "same-time"
              : relation === "overlap" ? "overlapping-events" : "undetermined",
        tenseAdjustment: "none"
      })
    });
  }

  const CLAUSE_LINKS = Object.freeze({
    "чтобы": "purpose",
    "для того чтобы": "purpose",
    "что": "content",
    "как": "manner-or-content"
  });
  function resolveClauseRelation(conjunction, context = "adverbial") {
    const marker = normalize(conjunction);
    const relation = CLAUSE_LINKS[marker] || null;
    if (!relation) return null;
    if (context === "adverbial" && relation === "content") return null;
    if (context === "complement" && relation === "purpose") return "purpose-complement";
    return relation;
  }
  function interpretPurposeClause(adverbial, matrixFeatures) {
    if (adverbial?.category !== "AdvCl" || adverbial.clauseRelation !== "purpose") return adverbial;
    const subordinateFeatures = adverbial.sentence?.clause?.features || {};
    return Object.freeze({
      ...adverbial,
      purposeInterpretation: Object.freeze({
        relation: "purpose",
        marker: adverbial.conjunction,
        scope: "subordinate-to-matrix-event",
        matrixTense: matrixFeatures?.tense || "unknown",
        subordinateMood: subordinateFeatures.mood || "unknown",
        subordinateTense: subordinateFeatures.tense || "unknown",
        goal: "intended-result-or-goal",
        automaticMoodAdjustment: "none"
      })
    });
  }

  const DISCOURSE_RELATIONS = Object.freeze({
    "потому что": "cause",
    "так как": "cause",
    "поскольку": "cause",
    "ибо": "cause",
    "хотя": "concession",
    "несмотря на то что": "concession",
    "пусть": "concession",
    "пускай": "concession"
  });
  function resolveDiscourseRelation(conjunction) {
    return DISCOURSE_RELATIONS[normalize(conjunction)] || null;
  }
  function interpretDiscourseClause(adverbial, matrixFeatures) {
    if (adverbial?.category !== "AdvCl" || !adverbial.discourseRelation) return adverbial;
    const subordinateFeatures = adverbial.sentence?.clause?.features || {};
    const relation = adverbial.discourseRelation;
    return Object.freeze({
      ...adverbial,
      discourseInterpretation: Object.freeze({
        relation,
        marker: adverbial.conjunction,
        source: "subordinator",
        scope: "subordinate-to-matrix-proposition",
        subordinateTense: subordinateFeatures.tense || "unknown",
        matrixTense: matrixFeatures?.tense || "unknown",
        subordinatePolarity: subordinateFeatures.polarity || "positive",
        matrixPolarity: matrixFeatures?.polarity || "positive",
        semanticRole: relation === "cause" ? "grounds-matrix-event"
          : "concedes-matrix-event",
        inference: relation === "cause" ? "supports-matrix-proposition"
          : "matrix-proposition-holds-despite-subordinate-proposition"
      })
    });
  }

  const CONDITIONAL_TYPES = new Set(["open", "hypothetical", "counterfactual", "unknown"]);
  function resolveConditionalType(conjunction, explicitType = null) {
    if (explicitType != null) return CONDITIONAL_TYPES.has(explicitType) ? explicitType : null;
    const marker = normalize(conjunction);
    return marker === "если бы" ? "hypothetical" : marker === "если" ? "open" : null;
  }
  function interpretConditionalClause(adverbial, matrixFeatures) {
    if (adverbial?.category !== "AdvCl" || !adverbial.conditionType) return adverbial;
    const subordinateFeatures = adverbial.sentence?.clause?.features || {};
    return Object.freeze({
      ...adverbial,
      conditionalInterpretation: Object.freeze({
        type: adverbial.conditionType,
        source: adverbial.conditionTypeSource,
        marker: adverbial.conjunction,
        protasisMood: subordinateFeatures.mood || "unknown",
        apodosisMood: matrixFeatures?.mood || "unknown",
        protasisTense: subordinateFeatures.tense || "unknown",
        apodosisTense: matrixFeatures?.tense || "unknown",
        moodAgreement: subordinateFeatures.mood && matrixFeatures?.mood
          ? subordinateFeatures.mood === matrixFeatures.mood ? "aligned" : "mixed"
          : "undetermined",
        expectedProtasis: adverbial.conditionType==="open"?Object.freeze({mood:"indicative",tense:"context-dependent"}):Object.freeze({mood:"indicative",tense:"past",...(adverbial.conjunction==="если бы"?{particle:"бы"}:{})}),
        expectedApodosis: adverbial.conditionType==="open"?Object.freeze(["indicative","imperative","conditional"]):Object.freeze(["conditional"]),
        canonicalPattern: adverbial.conditionType==="open"?(subordinateFeatures.mood&&subordinateFeatures.mood!=="indicative"?"noncanonical-protasis":"open-condition"):(matrixFeatures?.mood==="conditional"&&subordinateFeatures.tense==="past"&&subordinateFeatures.mood==="indicative"?"canonical-counterfactual":matrixFeatures?.mood?"noncanonical-apodosis":"underspecified"),
        automaticMoodAdjustment:"construction-level-protasis-past-indicative"
      })
    });
  }

  function mkPassV2(transitiveVerb, options = {}) {
    if(transitiveVerb?.category!=="V2")return null;
    const lexicalVerb=transitiveVerb.verb;
    if(!lexicalVerb||lexicalVerb.reflexive)return null;
    if(options.agent!=null&&options.agent.category!=="NP")return null;
    const features=mergeFeatures(
      {tense:"present",mood:"indicative",polarity:"positive",voice:"passive"},
      lexicalVerb.features,options.features,
      {tense:options.tense,mood:options.mood,polarity:options.polarity,voice:"passive"}
    );
    if(!features)return null;
    return node("VP",{
      verb:transitiveVerb,complements:Object.freeze([]),
      adverbials:Object.freeze((options.adverbials||[]).filter(item=>["Adv","PP","AdvCl","Gerund"].includes(item?.category))
        .map(item=>item?.category==="AdvCl"?interpretAdverbialClause(item,features):item)),
      postModifiers:Object.freeze([]),tense:features.tense,mood:features.mood,polarity:features.polarity,
      voice:"passive",features,passiveConstruction:"reflexive",
      ...(options.agent?{passiveAgent:options.agent}:{})
    });
  }

  function mkReflVP(transitiveVerb, options = {}) {
    const slash = transitiveVerb?.category === "VPSlash" ? transitiveVerb
      : transitiveVerb?.category === "V2" ? mkSlashV2a(transitiveVerb) : null;
    if (!slash) return null;
    const reflexiveObject = node("NP", { reflexivePronoun: true, grammaticalCase: slash.gap.case, caseExplicit: true, agreement: Object.freeze({ person: 3, number: "singular" }), animate: true });
    return mkComplSlash(slash, reflexiveObject);
  }

  function interpretAdverbialRelation(adverbial, matrixFeatures = {}) {
    if (adverbial?.category !== "AdvCl") return adverbial;
    const relation = adverbial.discourseRelation || adverbial.clauseRelation;
    if (!["cause", "concession", "purpose"].includes(relation)) return adverbial;
    const subordinateFeatures = adverbial.sentence?.clause?.features || {};
    const expectedMoods = relation === "purpose" ? Object.freeze(["infinitive", "conditional", "indicative"])
      : relation === "cause" ? Object.freeze(["indicative", "conditional"])
        : Object.freeze(["indicative", "conditional", "imperative"]);
    const observedMood = subordinateFeatures.mood || "unknown";
    return Object.freeze({ ...adverbial, relationInterpretation: Object.freeze({
      relation, marker: adverbial.conjunction,
      source: relation === "purpose" ? "clause-link-inventory" : "discourse-link-inventory",
      scope: relation === "purpose" ? "subordinate-goal-of-matrix-event" : "subordinate-to-matrix-proposition",
      semanticDirection: relation === "cause" ? "subordinate-explains-matrix"
        : relation === "concession" ? "matrix-holds-despite-subordinate" : "subordinate-is-intended-goal-of-matrix",
      matrixTense: matrixFeatures?.tense || "unknown", subordinateTense: subordinateFeatures.tense || "unknown",
      matrixPolarity: matrixFeatures?.polarity || "positive", subordinatePolarity: subordinateFeatures.polarity || "positive",
      expectedSubordinateMoods: expectedMoods, observedSubordinateMood: observedMood,
      moodAssessment: observedMood === "unknown" ? "undetermined" : expectedMoods.includes(observedMood) ? "within-expected-range" : "context-dependent",
      factuality: "not-inferred", causality: relation === "cause" ? "relation-marked-not-independent-proof" : "not-applicable",
      automaticTenseOrMoodAdjustment: "none"
    }) });
  }
  function interpretAdverbialClause(adverbial, matrixFeatures = {}) {
    if (adverbial?.category !== "AdvCl") return adverbial;
    const interpreted = interpretComparisonResultClause(interpretPurposeClause(interpretDiscourseClause(
      interpretConditionalClause(interpretTemporalClause(adverbial, matrixFeatures), matrixFeatures), matrixFeatures
    ), matrixFeatures), matrixFeatures);
    return interpretAdverbialRelation(interpreted, matrixFeatures);
  }

  function mkAdvVP(vp, adverb, options = {}) {
    if (vp?.category !== "VP" || !["Adv", "PP", "AdvCl", "Gerund"].includes(adverb?.category)) return null;
    const item = adverb.category === "AdvCl" ? interpretAdverbialClause(adverb, vp.features) : adverb;
    return node("VP", { ...vp, adverbials: Object.freeze([...(vp.adverbials || []), item]) });
  }
  function mkExtAdvVP(vp, adverb) {
    if (vp?.category !== "VP" || !["Adv", "PP", "AdvCl"].includes(adverb?.category)) return null;
    const interpreted = adverb.category === "AdvCl" ? interpretAdverbialClause(adverb, vp.features) : adverb;
    return node("VP", { ...vp, adverbials: Object.freeze([...(vp.adverbials || []), Object.freeze({ ...interpreted, extended: true })]) });
  }
  function mkAdVVP(adverb, vp) {
    if (adverb?.category !== "AdV" || vp?.category !== "VP") return null;
    return node("VP", { ...vp, adverbials: Object.freeze([Object.freeze({ category: "Adv", text: adverb.text, scope: "preverbal" }), ...(vp.adverbials || [])]) });
  }
  function mkAdvVPSlash(slash, adverb) {
    if (slash?.category !== "VPSlash" || !["Adv", "PP"].includes(adverb?.category)) return null;
    return node("VPSlash", { ...slash, adverbials: Object.freeze([...(slash.adverbials || []), adverb]) });
  }
  function mkAdVVPSlash(adverb, slash) {
    if (adverb?.category !== "AdV" || slash?.category !== "VPSlash") return null;
    return node("VPSlash", { ...slash, adverbials: Object.freeze([Object.freeze({ category: "Adv", text: adverb.text, scope: "preverbal" }), ...(slash.adverbials || [])]) });
  }
  function mkCompAdv(adverb) {
    return adverb?.category === "Adv"
      ? node("Comp", { complement: adverb, copula: "explicit", complementKind: "adverb" })
      : null;
  }
  function mkUseCopula() {
    return node("VP", {
      verb: mkV("быть"),
      complements: Object.freeze([]),
      adverbials: Object.freeze([]),
      postModifiers: Object.freeze([]),
      features: normalizeFeatures({ tense: "present", voice: "active" }),
      copulaOnly: true
    });
  }
  function mkUseComp(comp) {
    if (comp?.category !== "Comp" || !comp.complement) return null;
    return node("VP", {
      verb: mkV("быть"),
      complements: Object.freeze([comp.complement]),
      adverbials: Object.freeze([]),
      postModifiers: Object.freeze([]),
      features: normalizeFeatures({ tense: "present", voice: "active" }),
      copularComplement: true,
      copula: comp.copula || "dash",
      complementKind: comp.complementKind || comp.complement.category
    });
  }
  function mkVP(verb, complements = [], options = {}) {
    if (!verb || !["V", "V2", "V3", "VV", "VS", "VQ", "VA", "V2V", "V2S", "V2Q", "V2A"].includes(verb.category)) return null;
    const frames = verb.category === "V" ? [] : verb.complements;
    if (!Array.isArray(complements) || complements.length !== frames.length) return null;
    if (complements.some((item, index) => {
      const frame = frames[index], expected = frame.category || "NP";
      if (item?.category !== expected && !(["IP", "RP"].includes(item?.category) && expected === "NP")) return true;
      if (expected === "NP" && item?.caseExplicit && item.grammaticalCase !== frame.case) return true;
      return false;
    })) return null;
    const lexicalVerb = verb.category === "V" ? verb : verb.verb;
    const features = mergeFeatures(
      { tense: "present", mood: "indicative", polarity: "positive", voice: lexicalVerb?.voice || "active" },
      lexicalVerb?.features,
      options.features,
      { tense: options.tense, mood: options.mood, polarity: options.polarity }
    );
    if (!features) return null;
    const adverbials = (options.adverbials || [])
      .filter(item => ["Adv", "PP", "AdvCl", "Gerund"].includes(item?.category))
      .map(item => item?.category === "AdvCl" ? interpretAdverbialClause(item, features) : item);
    return node("VP", {
      verb,
      complements: Object.freeze(complements.slice()),
      adverbials: Object.freeze(adverbials),
      postModifiers: Object.freeze((options.postModifiers || []).slice()),
      tense: features.tense,
      mood: features.mood,
      polarity: features.polarity,
      voice: features.voice,
      features
    });
  }

  function mkConjVP(phrases, conjunction = "и") {
    const spec=normalizeCoordinationConjunction(conjunction);
    if(!Array.isArray(phrases)||phrases.length<2
      ||phrases.some(item=>!["VP","ConjVP"].includes(item?.category))
      ||!validCoordination(spec))return null;
    return node("ConjVP",{members:Object.freeze(phrases.slice()),conjunction:spec});
  }

  const COORDINATION_CATEGORIES = Object.freeze({ S: "S", RS: "RS", Adv: "Adv", AdV: "AdV", IAdv: "IAdv", AP: "AP", DAP: "DAP", NP: "NP", CN: "CN" });
  function coordinationMembers(value, kind) {
    if (Array.isArray(value)) return value;
    return value?.category === "List" + kind && Array.isArray(value.members) ? value.members : null;
  }
  function mkCoordinationBase(kind, first, second) {
    const category = COORDINATION_CATEGORIES[kind];
    if (!category || first?.category !== category || second?.category !== category) return null;
    return node("List" + kind, { members: Object.freeze([first, second]) });
  }
  function mkCoordinationCons(kind, item, list) {
    const category = COORDINATION_CATEGORIES[kind];
    const members = coordinationMembers(list, kind);
    if (!category || item?.category !== category || !members || members.length < 2) return null;
    return node("List" + kind, { members: Object.freeze([item, ...members]) });
  }

  function normalizeCoordinationConjunction(value, fallback = "и") {
    if (typeof value === "string") return Object.freeze({ text: value, correlative: false, first: null, second: null, kind: null });
    if (value?.category === "Conj" || value?.category === "DConj") {
      const first = value.s1 || value.first || null;
      const second = value.s2 || value.second || null;
      const correlative = Boolean(value.correlative || value.distributive || (first && second && first !== second));
      return Object.freeze({ text: value.text || [first, second].filter(Boolean).join("…") || fallback, first, second, correlative, kind: value.kind || null });
    }
    return Object.freeze({ text: fallback, correlative: false, first: null, second: null, kind: null });
  }
  function validCoordination(spec, allowConditional = false) {
    return ["и", "или"].includes(spec.text)
      || (spec.correlative && spec.first && spec.second && (
        spec.kind === "both7and_DConj" || spec.kind === "either7or_DConj"
        || (allowConditional && spec.kind === "if_then_Conj")
      ));
  }
  function formatCoordination(parts, conjunction) {
    if (!parts.length || parts.some(part => !part)) return null;
    if (parts.length === 1) return parts[0];
    const spec = normalizeCoordinationConjunction(conjunction);
    if (spec.correlative) return parts.map((part,index) => index===0 ? [spec.first,part].filter(Boolean).join(" ")
      : index===parts.length-1 ? [spec.second,part].filter(Boolean).join(" ") : part).join(", ");
    return parts.slice(0,-1).join(", ")+" "+spec.text+" "+parts[parts.length-1];
  }
  function mkConjS(sentences, conjunction = "и") {
    sentences = coordinationMembers(sentences, "S"); const spec = normalizeCoordinationConjunction(conjunction);
    if (!Array.isArray(sentences) || sentences.length < 2 || sentences.some(item => !["S","ConjS"].includes(item?.category)) || !validCoordination(spec,true)) return null;
    return node("ConjS", { members:Object.freeze(sentences.slice()), conjunction:spec });
  }
  function mkConjRS(items, conjunction="и") { items=coordinationMembers(items,"RS"); const spec=normalizeCoordinationConjunction(conjunction); return Array.isArray(items)&&items.length>1&&items.every(x=>x?.category==="RS")&&validCoordination(spec)?node("ConjRS",{members:Object.freeze(items.slice()),conjunction:spec}):null; }
  function mkConjAdv(items, conjunction="и") { items=coordinationMembers(items,"Adv"); const spec=normalizeCoordinationConjunction(conjunction); return Array.isArray(items)&&items.length>1&&items.every(x=>x?.category==="Adv")&&validCoordination(spec)?node("Adv",{members:Object.freeze(items.slice()),conjunction:spec}):null; }
  function mkConjAdV(items, conjunction="и") { items=coordinationMembers(items,"AdV"); const spec=normalizeCoordinationConjunction(conjunction); return Array.isArray(items)&&items.length>1&&items.every(x=>x?.category==="AdV")&&validCoordination(spec)?node("AdV",{members:Object.freeze(items.slice()),conjunction:spec}):null; }
  function mkConjIAdv(items, conjunction="и") { items=coordinationMembers(items,"IAdv"); const spec=normalizeCoordinationConjunction(conjunction); return Array.isArray(items)&&items.length>1&&items.every(x=>x?.category==="IAdv")&&validCoordination(spec)?node("IAdv",{members:Object.freeze(items.slice()),conjunction:spec}):null; }
  function mkConjCN(items, conjunction="и") {
    items=coordinationMembers(items,"CN"); const spec=normalizeCoordinationConjunction(conjunction);
    if(!Array.isArray(items)||items.length<2||!items.every(x=>x?.category==="CN")||!validCoordination(spec))return null;
    const nearest=items[items.length-1].agreement||{},disjunctive=spec.text==="или"||spec.kind==="either7or_DConj";
    const agreement=disjunctive?{...nearest,person:3,number:nearest.number||"singular"}:{person:3,number:"plural",gender:items.every(x=>x.agreement?.gender==="feminine")?"feminine":"masculine"};
    return node("CN",{members:Object.freeze(items.slice()),conjunction:spec,agreement:Object.freeze(agreement),animate:items.every(x=>x.animate||x.head?.animacy==="animate")});
  }
  function mkConjDet(items, conjunction="или") { items=coordinationMembers(items,"DAP"); const spec=normalizeCoordinationConjunction(conjunction); return Array.isArray(items)&&items.length>1&&items.every(x=>x?.category==="DAP")&&validCoordination(spec)?node("Det",{members:Object.freeze(items.slice()),conjunction:spec}):null; }
  function mkUtt(cat,value,extra={}) { return ["S","QS","Imp","IP","IAdv","NP","Adv","VP","CN","Card","AP","Interj"].includes(cat)&&value?.category===cat?node("Utt",{sourceCategory:cat,value,...extra}):null; }
  function mkUttS(x){return mkUtt("S",x)} function mkUttQS(x){return mkUtt("QS",x)}
  function mkUttImp(pol,imp,number="singular"){return imp?.category==="Imp"&&["singular","plural","polite"].includes(number)?node("Utt",{sourceCategory:"Imp",value:imp,polarity:pol?.polarity||pol||"positive",number}):null;}
  function mkUttIP(x){return mkUtt("IP",x)} function mkUttIAdv(x){return mkUtt("IAdv",x)} function mkUttNP(x){return mkUtt("NP",x)} function mkUttAdv(x){return mkUtt("Adv",x)} function mkUttVP(x){return mkUtt("VP",x)} function mkUttCN(x){return mkUtt("CN",x)} function mkUttCard(x){return mkUtt("Card",x)} function mkUttAP(x){return mkUtt("AP",x)} function mkUttInterj(x){return mkUtt("Interj",x)}
  function mkNoPConj(){return node("PConj",{text:""})} function mkPConjConj(x){const text=typeof x==="string"?x:x?.text||x?.s2;return text?node("PConj",{text}):null;}
  function mkNoVoc(){return node("Voc",{text:""})} function mkVocNP(x){return x?.category==="NP"?node("Voc",{phrase:x}):null;}
  function mkPhrUtt(p,u,v){return p?.category==="PConj"&&u?.category==="Utt"&&v?.category==="Voc"?node("Phr",{pconj:p,utterance:u,vocative:v}):null;}
  const GF_TENSES = Object.freeze({ TPres: "present", TPast: "past", TFut: "future", TCond: "conditional" });
  function mkTense(name) { return Object.prototype.hasOwnProperty.call(GF_TENSES,name) ? node("Tense",{name,tense:GF_TENSES[name]}) : null; }
  function mkAnteriority(name) { return ["ASimul","AAnter"].includes(name) ? node("Ant",{name,anteriority:name==="AAnter"?"anterior":"simultaneous"}) : null; }
  function mkTTAnt(tense, anteriority) {
    if (tense?.category!=="Tense" || anteriority?.category!=="Ant") return null;
    return node("Temp",{tense:tense.tense,tenseName:tense.name,anteriority:anteriority.anteriority,anteriorityName:anteriority.name,
      features:normalizeFeatures({tense:tense.tense==="conditional"?"past":tense.tense,mood:tense.tense==="conditional"?"conditional":"indicative",anteriority:anteriority.anteriority})});
  }
  function mkPolarity(name) { return name==="PPos" ? node("Pol",{polarity:"positive",name}) : name==="PNeg" ? node("Pol",{polarity:"negative",name}) : null; }
  function mkCleftNP(nounPhrase, relativeSentence) {
    if (nounPhrase?.category !== "NP" || relativeSentence?.category !== "RS") return null;
    return node("Cl", { idiom: "cleft-np", subject: nounPhrase, relativeClause: relativeSentence,
      features: normalizeFeatures({ person: 3, number: "singular", gender: "neuter" }) });
  }
  function mkCleftAdv(adverb, sentence) {
    if (!["Adv", "PP"].includes(adverb?.category) || sentence?.category !== "S") return null;
    return node("Cl", { idiom: "cleft-adv", adverb, sentence,
      features: normalizeFeatures({ person: 3, number: "singular", gender: "neuter" }) });
  }
  function mkExistNP(nounPhrase) {
    if (nounPhrase?.category !== "NP") return null;
    return node("Cl", { idiom: "existential", subject: nounPhrase,
      features: normalizeFeatures(nounPhrase.agreement || { person: 3, number: "singular", gender: "masculine" }) });
  }
  function mkExistNPAdv(nounPhrase, adverb) {
    if (nounPhrase?.category !== "NP" || !["Adv", "PP"].includes(adverb?.category)) return null;
    return node("Cl", { idiom: "existential-adverbial", subject: nounPhrase, adverb,
      features: normalizeFeatures(nounPhrase.agreement || { person: 3, number: "singular", gender: "masculine" }) });
  }
  function mkExistIP(interrogative) {
    return interrogative?.category === "IP" ? node("QCl", { kind: "existential-wh", question: interrogative }) : null;
  }
  function mkExistIPAdv(interrogative, adverb) {
    return interrogative?.category === "IP" && ["Adv", "PP"].includes(adverb?.category)
      ? node("QCl", { kind: "existential-wh-adverbial", question: interrogative, adverb }) : null;
  }
  function mkImpPl1(predicate) {
    return predicate?.category === "VP" ? node("Utt", { sourceCategory: "Idiom", value: { kind: "imp-pl1", predicate } }) : null;
  }
  function mkImpP3(nounPhrase, predicate) {
    return nounPhrase?.category === "NP" && predicate?.category === "VP"
      ? node("Utt", { sourceCategory: "Idiom", value: { kind: "imp-p3", subject: nounPhrase, predicate } }) : null;
  }
  function mkSelfAdvVP(predicate) {
    return predicate?.category === "VP" ? node("VP", { ...predicate, selfEmphasis: "postverbal" }) : null;
  }
  function mkSelfAdVVP(predicate) {
    return predicate?.category === "VP" ? node("VP", { ...predicate, selfEmphasis: "preverbal" }) : null;
  }
  function mkSelfNP(nounPhrase) {
    return nounPhrase?.category === "NP" ? node("NP", { ...nounPhrase, selfEmphasis: true }) : null;
  }

  function mkImpersCl(vp) { return vp?.category==="VP"&&validateGerundControl(vp,null,{idiom:"impersonal"}) ? node("Cl",{idiom:"impersonal",subject:null,predicate:vp,features:mergeFeatures(vp.features,{person:3,number:"singular",gender:"neuter"})}) : null; }
  function mkGenericCl(vp) { return vp?.category==="VP"&&validateGerundControl(vp,null,{idiom:"generic"}) ? node("Cl",{idiom:"generic",subject:null,predicate:vp,features:mergeFeatures(vp.features,{person:2,number:"singular",gender:"masculine"})}) : null; }
  function mkProgrVP(vp) { return vp?.category==="VP" ? node("VP",{...vp,progressive:true,progressiveStrategy:"russian-imperfective-present"}) : null; }
  function mkTEmpty(){return node("Text",{kind:"empty"})} function mkTFullStop(p,t){return p?.category==="Phr"&&t?.category==="Text"?node("Text",{kind:"full-stop",phrase:p,rest:t}):null;}
  function mkTQuestMark(p,t){return p?.category==="Phr"&&t?.category==="Text"?node("Text",{kind:"question",phrase:p,rest:t}):null;}
  function mkTExclMark(p,t){return p?.category==="Phr"&&t?.category==="Text"?node("Text",{kind:"exclamation",phrase:p,rest:t}):null;}

  function mkComplA2(adjective, complementNP) {
    if (adjective?.category !== "A2" || complementNP?.category !== "NP") return null;
    return node("AP", {
      members: Object.freeze([adjective]),
      complements: Object.freeze([{ frame: adjective.complement, phrase: complementNP }]),
      conjunction: null
    });
  }

  function mkAP(adjective) {
    if (!["A", "A2"].includes(adjective?.category)) return null;
    return node("AP", { members: Object.freeze([adjective]), conjunction: null });
  }

  function mkConjAP(phrases, conjunction = "и") {
    phrases=coordinationMembers(phrases,"AP"); const spec=normalizeCoordinationConjunction(conjunction);
    if(!Array.isArray(phrases)||phrases.length<2||phrases.some(item=>item?.category!=="AP")||!validCoordination(spec))return null;
    return node("AP",{members:Object.freeze(phrases.slice()),conjunction:spec});
  }
  function mkUseA2(adjective) {
    return adjective?.category === "A2" ? mkAP(adjective) : null;
  }
  function mkReflA2(adjective) {
    if (adjective?.category !== "A2") return null;
    return node("AP", { members: Object.freeze([adjective]), reflexive: true, complements: Object.freeze([]), conjunction: null });
  }
  function mkComparA(adjective, comparisonNP) {
    if (adjective?.category !== "A" || comparisonNP?.category !== "NP") return null;
    return node("AP", { members: Object.freeze([adjective]), degree: "comparative", comparisonNP, comparisonCase: "genitive", conjunction: null });
  }
  function mkUseComparA(adjective) {
    return adjective?.category === "A" ? node("AP", { members: Object.freeze([adjective]), degree: "comparative", conjunction: null }) : null;
  }
  function mkCAdv(text="более",preposition="чем",options={}) {
    const marker=String(text||"").trim(),link=String(preposition||"чем").trim();
    return marker&&link?node("CAdv",{text:marker,preposition:link,punctuation:options.punctuation!==false}):null;
  }
  function mkCAdvAP(comparative, adjectivePhrase, comparisonNP) {
    if (comparative?.category !== "CAdv" || adjectivePhrase?.category !== "AP" || comparisonNP?.category !== "NP") return null;
    return node("AP", { ...adjectivePhrase, comparative, comparisonNP, comparisonCase: "nominative" });
  }
  function mkAdjOrd(ordinal) {
    return ordinal?.category === "Ord" ? node("AP", { members: Object.freeze([ordinal]), degree: "superlative", conjunction: null }) : null;
  }
  function mkSentAP(adjectivePhrase, sentenceComplement) {
    if (adjectivePhrase?.category !== "AP" || sentenceComplement?.category !== "SC") return null;
    return node("AP", { ...adjectivePhrase, sententialComplement: sentenceComplement });
  }
  function mkAdA(text) {
    if (!text) return null;
    return node("AdA", { text: String(text) });
  }
  function mkAdAP(adAdjective, adjectivePhrase) {
    if (adAdjective?.category !== "AdA" || adjectivePhrase?.category !== "AP") return null;
    return node("AP", { ...adjectivePhrase, adAdjective });
  }
  function mkAdvAP(adjectivePhrase, adverb) {
    if (adjectivePhrase?.category !== "AP" || !["Adv", "PP"].includes(adverb?.category)) return null;
    return node("AP", { ...adjectivePhrase, postAdverb: adverb });
  }
  function mkPositAdvAdj(adjective) {
    return adjective?.category === "A" ? node("Adv", { sourceAdjective: adjective, derivation: "positive-adverb" }) : null;
  }
  function mkPrepNP(preposition, nounPhrase) {
    if (preposition?.category !== "Prep" || nounPhrase?.category !== "NP") return null;
    return node("Adv", { preposition, phrase: nounPhrase, derivation: "prepositional-adverb" });
  }
  function mkComparAdvAdj(comparative, adjective, nounPhrase) {
    if (comparative?.category !== "CAdv" || adjective?.category !== "A" || nounPhrase?.category !== "NP") return null;
    return node("Adv", { comparative, sourceAdjective: adjective, comparisonNP: nounPhrase, comparisonCase: "nominative" });
  }
  function mkComparAdvAdjS(comparative, adjective, sentence) {
    if (comparative?.category !== "CAdv" || adjective?.category !== "A" || sentence?.category !== "S") return null;
    return node("Adv", { comparative, sourceAdjective: adjective, comparisonSentence: sentence });
  }
  function mkAdAdv(adAdjective, adverb) {
    if (adAdjective?.category !== "AdA" || adverb?.category !== "Adv") return null;
    return node("Adv", { ...adverb, adAdjective });
  }
  function mkPositAdAAdj(adjective) {
    return adjective?.category === "A" ? node("AdA", { sourceAdjective: adjective }) : null;
  }
  function mkSubj(text) {
    return text ? node("Subj", { text: String(text) }) : null;
  }
  function mkSubjS(subordinator, sentence) {
    if (subordinator?.category !== "Subj" || sentence?.category !== "S") return null;
    return node("Adv", { subordinator, sentence, derivation: "subordinate-adverbial" });
  }
  function mkEmbedS(sentence) {
    return sentence?.category === "S" ? node("SC", { source: sentence, marker: "что" }) : null;
  }
  function mkEmbedQS(question) {
    return question?.category === "QS" ? node("SC", { source: question, marker: null }) : null;
  }
  function mkEmbedVP(phrase) {
    return phrase?.category === "VP" ? node("SC", { source: phrase, marker: null }) : null;
  }
  function mkAdnCAdv(comparative) {
    return comparative?.category==="CAdv"?node("AdN",{comparative:Object.freeze({...comparative,punctuation:false})}):null;
  }


  function mkComp(complement, options = {}) {
    const normalized = complement?.category === "CN" ? mkNP(complement) : complement;
    if (!["NP", "AP"].includes(normalized?.category)) return null;
    return node("Comp", { complement: normalized, copula: options.copula || (normalized.category === "AP" ? "instrumental" : "dash") });
  }

  const INTERROGATIVE_FORMS = Object.freeze({
    кто: Object.freeze({ nominative: "кто", genitive: "кого", dative: "кому", accusative: "кого", instrumental: "кем", prepositional: "ком" }),
    что: Object.freeze({ nominative: "что", genitive: "чего", dative: "чему", accusative: "что", instrumental: "чем", prepositional: "чем" })
  });

  function mkIP(lemma, options = {}) {
    const normalized = normalize(lemma);
    if (!INTERROGATIVE_FORMS[normalized]) return null;
    const grammaticalCase = validCase(options.grammaticalCase || "nominative");
    return node("IP", { lemma: normalized, grammaticalCase, agreement: Object.freeze({ person: 3, number: "singular", gender: normalized === "что" ? "neuter" : "masculine" }), animate: normalized === "кто" });
  }

  const INTERROGATIVE_ADVERBS = new Set(["где", "куда", "откуда", "когда", "почему", "зачем", "как"]);

  function mkIAdv(text) {
    const value = normalize(text);
    return INTERROGATIVE_ADVERBS.has(value) ? node("IAdv", { text: value }) : null;
  }

  function mkIQuant(lemma = "какой", options = {}) {
    const value=normalize(lemma),gender=options.gender||"masculine",number=options.number||"singular";
    if(!["какой","который","сколько"].includes(value)||!["masculine","feminine","neuter"].includes(gender)||!["singular","plural"].includes(number))return null;
    return node("IQuant",{lemma:value,gender,number});
  }
  function mkIDet(quantifier, numeral) {
    if (quantifier?.category !== "IQuant" || numeral?.category !== "Num") return null;
    return node("IDet", { quantifier, numeral });
  }
  function mkIdetCN(determiner, commonNoun) {
    if (determiner?.category !== "IDet" || commonNoun?.category !== "CN") return null;
    return node("IP", { lemma: determiner.quantifier.lemma, interrogativeDeterminer: determiner, cn: commonNoun,
      grammaticalCase: "nominative", agreement: Object.freeze({ person: 3, number: determiner.numeral.number || (determiner.numeral.value === 1 ? "singular" : "plural"), gender: commonNoun.head.gender || "masculine" }),
      animate: commonNoun.head.animacy === "animate" });
  }
  function mkIdetIP(determiner) {
    if (determiner?.category !== "IDet") return null;
    return node("IP", { lemma: determiner.quantifier.lemma, interrogativeDeterminer: determiner,
      grammaticalCase: "nominative", agreement: Object.freeze({ person: 3, number: determiner.numeral.number || (determiner.numeral.value === 1 ? "singular" : "plural"), gender: determiner.quantifier.gender || "masculine" }), animate: false });
  }
  function mkAdvIP(interrogative, adverb) {
    if (interrogative?.category !== "IP" || !["Adv", "PP"].includes(adverb?.category)) return null;
    return node("IP", { ...interrogative, adverbModifier: adverb });
  }
  function mkPrepIP(preposition, interrogative) {
    if (preposition?.category !== "Prep" || interrogative?.category !== "IP") return null;
    return node("IAdv", { preposition, phrase: interrogative });
  }
  function mkAdvIAdv(interrogativeAdverb, adverb) {
    if (interrogativeAdverb?.category !== "IAdv" || !["Adv", "PP"].includes(adverb?.category)) return null;
    return node("IAdv", { ...interrogativeAdverb, modifiers: Object.freeze([...(interrogativeAdverb.modifiers || []), adverb]) });
  }
  function mkCompIAdv(interrogativeAdverb) {
    return interrogativeAdverb?.category === "IAdv" ? node("IComp", { interrogativeAdverb }) : null;
  }
  function mkCompIP(interrogative) {
    return interrogative?.category === "IP" ? node("IComp", { interrogative }) : null;
  }
  function mkQuestIComp(interrogativeComplement, nounPhrase) {
    if (interrogativeComplement?.category !== "IComp" || nounPhrase?.category !== "NP") return null;
    return node("QCl", { kind: "wh-complement", question: interrogativeComplement, subject: nounPhrase, predicate: null });
  }
  function mkComplSlashIP(slash, interrogative) {
    if (slash?.category !== "VPSlash" || interrogative?.category !== "IP" || (slash.gap?.category || "NP") !== "NP") return null;
    const placeholder = node("IP", { ...interrogative, grammaticalCase: slash.gap.case || "accusative" });
    const inserted = insertSlashComplement(slash, placeholder);
    const predicate = inserted ? mkVP(slash.verb, inserted.complements, {
      adverbials: slash.adverbials || [],
      features: slash.features || {}
    }) : null;
    return predicate ? node("QVP", { predicate, question: placeholder, complementIndex: inserted.index, adverbials: Object.freeze([]) }) : null;
  }
  function mkAdvQVP(predicate, interrogativeAdverb) {
    if (predicate?.category !== "VP" || interrogativeAdverb?.category !== "IAdv") return null;
    return node("QVP", { predicate, question: null, complementIndex: -1, adverbials: Object.freeze([interrogativeAdverb]) });
  }
  function mkAddAdvQVP(questionVP, interrogativeAdverb) {
    if (questionVP?.category !== "QVP" || interrogativeAdverb?.category !== "IAdv") return null;
    return node("QVP", { ...questionVP, adverbials: Object.freeze([...(questionVP.adverbials || []), interrogativeAdverb]) });
  }
  function mkQuestQVP(interrogative, questionVP) {
    if (interrogative?.category !== "IP" || questionVP?.category !== "QVP") return null;
    return node("QCl", { kind: "multi-wh", question: interrogative, subject: null, predicate: questionVP });
  }

  async function realizeIAdv(adverb) {
    if (adverb?.category !== "IAdv") return null;
    if (Array.isArray(adverb.members)) {
      const parts = [];
      for (const member of adverb.members) {
        const part = await realizeIAdv(member);
        if (!part) return null;
        parts.push(part);
      }
      return parts.length > 1
        ? parts.slice(0, -1).join(", ") + " " + (adverb.conjunction || "и") + " " + parts[parts.length - 1]
        : parts[0] || null;
    }
    let result = adverb.text || "";
    if (adverb.preposition && adverb.phrase) {
      const phrase = await realizeIP(adverb.phrase, adverb.preposition.grammaticalCase);
      if (!phrase) return null;
      result = adverb.preposition.text + " " + phrase;
    }
    if (!result) return null;
    for (const modifier of adverb.modifiers || []) {
      const text = modifier.category === "PP" ? await realizePP(modifier) : await realizeAdverb(modifier);
      if (!text) return null;
      result += " " + text;
    }
    return result;
  }
  async function realizeIP(phrase, grammaticalCase = null) {
    if (phrase?.category !== "IP") return null;
    const targetCase = validCase(grammaticalCase || phrase.grammaticalCase);
    let result = INTERROGATIVE_FORMS[phrase.lemma]?.[targetCase] || null;
    if (phrase.interrogativeDeterminer) {
      const quantifier = phrase.interrogativeDeterminer.quantifier;
      const agreement = phrase.agreement || {};
      const numeral = phrase.interrogativeDeterminer.numeral;
      const howMany = quantifier.lemma === "сколько";
      const adjective = howMany
        ? ({ nominative: "сколько", genitive: "скольких", dative: "скольким", accusative: phrase.animate ? "скольких" : "сколько", instrumental: "сколькими", prepositional: "скольких" })[targetCase]
        : await root.morphologyEngine?.inflect?.(quantifier.lemma, {
          partOfSpeech: "adjective", case: targetCase,
          number: agreement.number || "singular", gender: agreement.gender || "masculine",
          animate: phrase.animate
        });
      if (!adjective) return null;
      if (phrase.cn) {
        const nounCase=howMany&&["nominative","accusative"].includes(targetCase)?"genitive":targetCase;
        const nounNumber=howMany?"plural":agreement.number;
        const nounPhrase = mkNP(phrase.cn, { grammaticalCase: nounCase, number: nounNumber, gender: agreement.gender });
        const noun = nounPhrase ? await realizeNP(nounPhrase, nounCase) : null;
        if (!noun) return null;
        const hasNumericValue=numeral?.value!=null;
        const generated=hasNumericValue?renderRussianCardinal(Number(numeral.value),agreement.gender||"masculine"):null;
        const masculineGenerated=hasNumericValue?renderRussianCardinal(Number(numeral.value),"masculine"):null;
        const custom=hasNumericValue&&numeral.surface&&numeral.surface!==generated&&numeral.surface!==masculineGenerated?numeral.surface:null;
        const numberForm=howMany||!hasNumericValue?"":numeral.forms?.[targetCase]||(custom&&/^\d+(?:[.,]\d+)?$/u.test(custom)?custom:custom&&["nominative","accusative"].includes(targetCase)?custom:custom?null:renderRussianCardinalInflected(Number(numeral.value),agreement.gender||"masculine",targetCase,phrase.animate&&targetCase==="accusative"));
        if(!howMany&&hasNumericValue&&!numberForm)return null;
        const number=numberForm&&Number(numeral.value)!==1?numberForm:"";
        result = [adjective,number,noun].filter(Boolean).join(" ");
      } else {
        const hasNumericValue=numeral?.value!=null;
        const generated=hasNumericValue?renderRussianCardinal(Number(numeral.value),agreement.gender||"masculine"):null;
        const masculineGenerated=hasNumericValue?renderRussianCardinal(Number(numeral.value),"masculine"):null;
        const custom=hasNumericValue&&numeral.surface&&numeral.surface!==generated&&numeral.surface!==masculineGenerated?numeral.surface:null;
        const numberForm=howMany||!hasNumericValue?"":numeral.forms?.[targetCase]||(custom&&/^\d+(?:[.,]\d+)?$/u.test(custom)?custom:custom&&["nominative","accusative"].includes(targetCase)?custom:custom?null:renderRussianCardinalInflected(Number(numeral.value),agreement.gender||"masculine",targetCase,phrase.animate&&targetCase==="accusative"));
        if(!howMany&&hasNumericValue&&!numberForm)return null;
        const number=numberForm&&Number(numeral.value)!==1?numberForm:"";
        result = [adjective,number].filter(Boolean).join(" ");
      }
    }
    if (!result) return null;
    if (phrase.adverbModifier) {
      const modifier = phrase.adverbModifier.category === "PP"
        ? await realizePP(phrase.adverbModifier)
        : await root.syntaxGenerator?.realizeAdverb?.(phrase.adverbModifier);
      if (!modifier) return null;
      result += " " + modifier;
    }
    return result;
  }

  function sentenceFeatures(temp, polarity) {
    const source=typeof temp==="object"?(temp.features||temp):{};
    const tense=typeof temp==="string"?temp:temp?.tense||source.tense;
    const mood=source.mood||temp?.mood||null;
    const anteriority=source.anteriority||temp?.anteriority||null;
    const polarityValue=typeof polarity==="string"?polarity:polarity?.polarity;
    const normalizedTense=({Pres:"present",Past:"past",Fut:"future",Cond:"past"})[tense]||tense;
    const normalizedPolarity=({Pos:"positive",Neg:"negative"})[polarityValue]||polarityValue;
    return mergeFeatures({
      ...(normalizedTense?{tense:normalizedTense}:{}),
      ...(mood?{mood}:{}),
      ...(anteriority?{anteriority}:{}),
      ...(normalizedPolarity?{polarity:normalizedPolarity}:{})
    });
  }

  function applyClauseFeatures(predicate, features) {
    if(!predicate)return null;
    if(predicate.category==="VP"){
      const merged=mergeFeatures(predicate.features||{},features);
      return merged?{...predicate,features:merged}:null;
    }
    if(predicate.category==="ConjVP"){
      const members=(predicate.members||[]).map(member=>applyClauseFeatures(member,features));
      if(!members.length||members.some(member=>!member))return null;
      const wrapperFeatures=mergeFeatures(predicate.features||{},features);
      return {...predicate,members:Object.freeze(members),...(wrapperFeatures?{features:wrapperFeatures}:{})};
    }
    return predicate;
  }

  function applyClauseAdverbials(predicate, adverbials) {
    if(predicate?.category==="VP")return {...predicate,adverbials:Object.freeze([...(predicate.adverbials||[]),...adverbials])};
    if(predicate?.category==="ConjVP"){
      const members=(predicate.members||[]).map(member=>applyClauseAdverbials(member,adverbials));
      return {...predicate,members:Object.freeze(members)};
    }
    return predicate;
  }

  function mkImpVP(predicate, options = {}) {
    if (predicate?.category !== "VP") return null;
    const features = mergeFeatures(predicate.features, { mood: "imperative", polarity: options.polarity || "positive" });
    return features ? node("Imp", { predicate: { ...predicate, features }, number: options.number || "singular" }) : null;
  }
  function mkAdvImp(adverb, imperative) {
    if (!["Adv", "PP"].includes(adverb?.category) || imperative?.category !== "Imp") return null;
    return node("Imp", { ...imperative, adverb });
  }

  function mkPredSCVP(sentenceComplement, predicate) {
    if (sentenceComplement?.category !== "SC" || predicate?.category !== "VP") return null;
    return mkCl(sentenceComplement, predicate);
  }

  function mkUseCl(temp, polarity, clause) {
    if(clause?.category!=="Cl")return null;
    const features=sentenceFeatures(temp,polarity);
    if(!features)return null;
    const predicate=applyClauseFeatures(clause.predicate,features);
    if(["VP","ConjVP"].includes(clause.predicate?.category)&&!predicate)return null;
    const clauseFeatures=mergeFeatures(clause.features||{},features);
    if(!clauseFeatures)return null;
    return node("S",{clause:{...clause,predicate,features:clauseFeatures}});
  }

  function mkUseQCl(temp, polarity, questionClause) {
    if(questionClause?.category!=="QCl")return null;
    const features=sentenceFeatures(temp,polarity);
    if(!features)return null;
    let predicate=questionClause.predicate||null;
    if(predicate?.category==="QVP"){
      const inner=applyClauseFeatures(predicate.predicate,features);
      if(!inner)return null;
      const wrapperFeatures=mergeFeatures(predicate.features||{},features);
      predicate={...predicate,...(wrapperFeatures?{features:wrapperFeatures}:{}),predicate:inner};
    }else if(predicate?.category==="VP"||predicate?.category==="ConjVP"){
      predicate=applyClauseFeatures(predicate,features);
      if(!predicate)return null;
    }
    return node("QS",{clause:{...questionClause,predicate,features}});
  }

  function mkAdvS(adverb, sentence, options = false) {
    if (!["Adv", "PP", "AdvCl"].includes(adverb?.category) || sentence?.category !== "S") return null;
    const config = typeof options === "boolean" ? { extended: options } : options || {};
    const position = config.position || "initial";
    if (!["initial", "final"].includes(position)) return null;
    const matrixFeatures=sentence.clause?.features||{};
    const interpreted=adverb.category==="AdvCl"?interpretAdverbialClause(adverb,matrixFeatures):adverb;
    const condition=interpreted.conditionalInterpretation;
    if(condition){
      const protasis=interpreted.sentence?.clause?.features||{};
      if(!condition.expectedApodosis.includes(matrixFeatures.mood)||protasis.mood!=="indicative"
        ||(condition.expectedProtasis.tense!=="context-dependent"&&protasis.tense!==condition.expectedProtasis.tense))return null;
    }
    return node("S",{...sentence,sentenceModifiers:Object.freeze([...(sentence.sentenceModifiers||[]),{
      adverb:interpreted,extended:interpreted.category==="AdvCl"||Boolean(config.extended),position
    }])});
  }
  function mkExtAdvS(adverb, sentence) { return mkAdvS(adverb, sentence, { extended: true }); }

  function mkSSubjS(first,subordinator,second) {
    if(first?.category!=="S"||subordinator?.category!=="Subj"||second?.category!=="S"||!String(subordinator.text||"").trim())return null;
    return node("S",{...first,subordinateClause:Object.freeze({sentence:second,subordinator:subordinator.text})});
  }

  function mkRelS(sentence,relativeSentence) {
    if(sentence?.category!=="S"||relativeSentence?.category!=="RS")return null;
    return node("S",{...sentence,relativeSentence:Object.freeze({...relativeSentence,antecedentType:"sentence"})});
  }

  function mkSlashVP(subject, slash) {
    if (subject?.category !== "NP" || slash?.category !== "VPSlash") return null;
    return node("ClSlash", { subject, slash, predicate: null });
  }
  function mkAdvSlash(clauseSlash, adverb) {
    if (clauseSlash?.category !== "ClSlash" || !["Adv", "PP"].includes(adverb?.category)) return null;
    return node("ClSlash", { ...clauseSlash, adverbials: Object.freeze([...(clauseSlash.adverbials || []), adverb]) });
  }
  function mkSlashPrep(clause, preposition) {
    if (clause?.category !== "Cl" || preposition?.category !== "Prep" || clause.subject?.category !== "NP" || clause.predicate?.category !== "VP") return null;
    const slash = mkVPSlashPrep(clause.predicate, preposition);
    return slash ? node("ClSlash", { subject: clause.subject, slash, features: clause.features, slashKind: "prepositional" }) : null;
  }
  function buildEmbeddedSlashSentence(sentenceSlash,gapFill=null) {
    const source=sentenceSlash?.source;
    if(source?.category!=="ClSlash")return null;
    if(source.baseClause?.category==="Cl"){
      const base=source.baseClause,predicate=base.predicate,features=sentenceSlash.features||{};
      let nextPredicate=predicate;
      if(source.embeddedSentenceSlash){
        const embedded=buildEmbeddedSlashSentence(source.embeddedSentenceSlash,gapFill);
        if(!embedded||predicate?.category!=="VP")return null;
        const index=Number.isInteger(source.embeddedComplementIndex)?source.embeddedComplementIndex:0;
        const complements=(predicate.complements||[]).slice();
        if(index<0||index>=complements.length)return null;
        complements[index]=embedded;
        nextPredicate={...predicate,complements:Object.freeze(complements)};
      }
      if(["VP","ConjVP"].includes(nextPredicate?.category))nextPredicate=applyClauseFeatures(nextPredicate,features);
      if(["VP","ConjVP"].includes(predicate?.category)&&!nextPredicate)return null;
      if(["VP","ConjVP"].includes(nextPredicate?.category))nextPredicate=applyClauseAdverbials(nextPredicate,source.adverbials||[]);
      const clauseFeatures=mergeFeatures(base.features||{},features);
      if(!clauseFeatures)return null;
      return node("S",{clause:{...base,predicate:nextPredicate,features:clauseFeatures},features:clauseFeatures});
    }
    const slash=source.slash;
    if(!source.subject||!slash?.verb)return null;
    const frames=slash.verb.complements||[];
    const gapIndex=Number.isInteger(slash.gapIndex)?slash.gapIndex:0;
    if(gapIndex<0||gapIndex>=frames.length)return null;
    const complements=Array.from({length:frames.length},(_,index)=>slash.complements?.[index]||null);
    if(gapFill){
      const expected=slash.gap?.category||"NP";
      if(expected==="NP"?!["NP","IP","RP"].includes(gapFill.category):gapFill.category!==expected)return null;
      complements[gapIndex]=gapFill;
    }else complements[gapIndex]=null;
    const features=sentenceSlash.features||slash.features||{};
    const predicate=node("VP",{
      verb:slash.verb,complements:Object.freeze(complements),
      adverbials:Object.freeze([...(slash.adverbials||[]),...(source.adverbials||[])]),features
    });
    const clause=node("Cl",{subject:source.subject,predicate,features});
    return node("S",{clause,features});
  }
  function mkSlashVS(subject, verb, sentenceSlash) {
    if (subject?.category !== "NP" || verb?.category !== "VS" || sentenceSlash?.category !== "SSlash") return null;
    const embedded = buildEmbeddedSlashSentence(sentenceSlash);
    if (!embedded) return null;
    const predicate = mkVP(verb, [embedded]);
    if (!predicate) return null;
    const innerGap = sentenceSlash.source?.gap || sentenceSlash.source?.slash?.gap || {};
    const baseClause = node("Cl", { subject, predicate });
    return node("ClSlash",{
      baseClause,
      gap:Object.freeze({category:innerGap.category||"NP",case:innerGap.case||"accusative",preposition:innerGap.preposition||null}),
      slashKind:"sentence-complement",embeddedSentenceSlash:sentenceSlash,embeddedComplementIndex:0
    });
  }

  function mkQuestCl(clause) {
    if (clause?.category !== "Cl" || clause.subject?.category !== "NP" || clause.predicate?.category !== "VP") return null;
    return node("QCl", { kind: "polar", question: null, subject: clause.subject, predicate: clause.predicate, features: clause.features });
  }
  function mkQuestVP(interrogative, predicate) {
    if (interrogative?.category !== "IP" || predicate?.category !== "VP") return null;
    return node("QCl", { kind: "wh-subject", question: interrogative, subject: null, predicate });
  }
  function mkQuestIAdv(interrogativeAdverb, clause) {
    if (interrogativeAdverb?.category !== "IAdv" || clause?.category !== "Cl" || clause.subject?.category !== "NP" || clause.predicate?.category !== "VP") return null;
    return node("QCl", { kind: "wh-adverb", question: interrogativeAdverb, subject: clause.subject, predicate: clause.predicate, features: clause.features });
  }
  function mkQuestSlash(interrogative, clauseSlash) {
    if (interrogative?.category !== "IP" || clauseSlash?.category !== "ClSlash") return null;
    if(clauseSlash.baseClause){
      const gap=clauseSlash.gap||{},question=node("IP",{...interrogative,grammaticalCase:gap.case||"accusative"});
      let predicate=clauseSlash.baseClause.predicate;
      if(clauseSlash.embeddedSentenceSlash){
        const embedded=buildEmbeddedSlashSentence(clauseSlash.embeddedSentenceSlash,question);
        if(!embedded||predicate?.category!=="VP")return null;
        const complements=(predicate.complements||[]).slice(),index=clauseSlash.embeddedComplementIndex??0;
        if(index<0||index>=complements.length)return null;
        complements[index]=embedded;predicate={...predicate,complements:Object.freeze(complements)};
      }
      if(clauseSlash.adverbials?.length)predicate=applyClauseAdverbials(predicate,clauseSlash.adverbials);
      return node("QCl",{kind:"wh-object",question,subject:clauseSlash.baseClause.subject,predicate,complementIndex:-1,preposition:gap.preposition||null});
    }
    if (!clauseSlash.subject || !clauseSlash.slash) return null;
    const slash = clauseSlash.slash;
    const placeholder = node("IP", { ...interrogative, grammaticalCase: slash.gap.case || "accusative" });
    const inserted = insertSlashComplement(slash, placeholder);
    const predicate = inserted && mkVP(slash.verb, inserted.complements, {
      adverbials: [...(slash.adverbials || []), ...(clauseSlash.adverbials || [])],
      features: slash.features || clauseSlash.features || {}
    });
    if (!predicate) return null;
    return node("QCl", { kind: "wh-object", question: placeholder, subject: clauseSlash.subject, predicate, complementIndex: inserted.index, preposition: slash.gap.preposition || null });
  }

  function mkRelCl(clause) {
    return clause?.category === "Cl" ? node("RCl", { kind: "relative-clause", sourceClause: clause }) : null;
  }
  function mkRelVP(relativePronoun, predicate) {
    if (relativePronoun?.category !== "RP" || predicate?.category !== "VP") return null;
    return node("RCl", { kind: "relative-subject", subject: null, predicate, relativePronoun });
  }
  function mkRelSlash(relativePronoun, clauseSlash) {
    if (relativePronoun?.category !== "RP" || clauseSlash?.category !== "ClSlash") return null;
    if(clauseSlash.baseClause){
      const gap=clauseSlash.gap||{},placeholder=node("RP",{...relativePronoun,grammaticalCase:gap.case||"accusative"});
      let predicate=clauseSlash.baseClause.predicate;
      if(clauseSlash.embeddedSentenceSlash){
        const embedded=buildEmbeddedSlashSentence(clauseSlash.embeddedSentenceSlash,placeholder);
        if(!embedded||predicate?.category!=="VP")return null;
        const complements=(predicate.complements||[]).slice(),index=clauseSlash.embeddedComplementIndex??0;
        if(index<0||index>=complements.length)return null;
        complements[index]=embedded;predicate={...predicate,complements:Object.freeze(complements)};
      }
      if(clauseSlash.adverbials?.length)predicate=applyClauseAdverbials(predicate,clauseSlash.adverbials);
      return node("RCl",{kind:"relative-object",subject:clauseSlash.baseClause.subject,predicate,complementIndex:-1,relativePronoun:placeholder,relativeCase:gap.case||"accusative",preposition:gap.preposition||null});
    }
    if (!clauseSlash.subject || !clauseSlash.slash) return null;
    const slash = clauseSlash.slash;
    const placeholder = node("RP", { ...relativePronoun, grammaticalCase: slash.gap.case || "accusative" });
    const inserted = insertSlashComplement(slash, placeholder);
    const predicate = inserted && mkVP(slash.verb, inserted.complements, {
      adverbials: [...(slash.adverbials || []), ...(clauseSlash.adverbials || [])],
      features: slash.features || clauseSlash.features || {}
    });
    return predicate ? node("RCl", { kind: "relative-object", subject: clauseSlash.subject, predicate, complementIndex: inserted.index, relativePronoun: placeholder, relativeCase: slash.gap.case || "accusative", preposition: slash.gap.preposition || null }) : null;
  }
  function mkFunRP(preposition, nounPhrase, relativePronoun) {
    if (preposition?.category !== "Prep" || nounPhrase?.category !== "NP" || relativePronoun?.category !== "RP") return null;
    return node("RP", { prefix: nounPhrase, preposition, relativePronoun });
  }
  function mkUseRCl(temp, polarity, relativeClause) {
    if(relativeClause?.category!=="RCl")return null;
    const features=sentenceFeatures(temp,polarity);
    if(!features)return null;
    let normalized=relativeClause;
    if(relativeClause.kind==="relative-clause"&&relativeClause.sourceClause?.category==="Cl"){
      const source=relativeClause.sourceClause,predicate=applyClauseFeatures(source.predicate,features);
      if(["VP","ConjVP"].includes(source.predicate?.category)&&!predicate)return null;
      const sourceFeatures=mergeFeatures(source.features||{},features);
      if(!sourceFeatures)return null;
      normalized={...relativeClause,sourceClause:{...source,predicate,features:sourceFeatures}};
    }else{
      const predicate=applyClauseFeatures(relativeClause.predicate,features);
      if(["VP","ConjVP"].includes(relativeClause.predicate?.category)&&!predicate)return null;
      normalized={...relativeClause,predicate};
    }
    return node("RS",{relativeClause:normalized,features});
  }

  function mkUseSlash(temp, polarity, clauseSlash) {
    if (clauseSlash?.category !== "ClSlash") return null;
    const features = sentenceFeatures(temp, polarity);
    return features ? node("SSlash", { source: clauseSlash, features }) : null;
  }

  function mkQCl(question, subject, predicate, options = {}) {
    const kind = options.kind || (question ? "wh-subject" : "polar");
    if (!["polar", "wh-subject", "wh-adverb", "wh-object"].includes(kind) || predicate?.category !== "VP") return null;
    if (kind === "polar" && subject?.category !== "NP") return null;
    if (kind === "wh-subject" && (question?.category !== "IP" || subject !== null)) return null;
    if (kind === "wh-adverb" && (question?.category !== "IAdv" || subject?.category !== "NP")) return null;
    const complementIndex = Number.isInteger(options.complementIndex) ? options.complementIndex : -1;
    if (kind === "wh-object" && (question?.category !== "IP" || subject?.category !== "NP"
      || complementIndex < 0 || predicate.complements[complementIndex]?.category !== "IP")) return null;
    return node("QCl", { kind, question: question || null, subject: subject || null, predicate, complementIndex });
  }

  function mkQS(questionClause) {
    return questionClause?.category === "QCl" ? node("QS", { clause: questionClause }) : null;
  }
  function gerundsInPredicate(predicate, result = []) {
    if (predicate?.category === "ConjVP") {
      for (const member of predicate.members || []) gerundsInPredicate(member, result);
    } else if (predicate?.category === "VP") {
      for (const item of predicate.adverbials || []) if (item?.category === "Gerund") result.push(item);
    }
    return result;
  }
  function sameSyntacticSubject(left, right) {
    if (left === right) return true;
    if (!left || !right) return false;
    return Boolean(left.referentId && right.referentId && left.referentId === right.referentId);
  }
  function validateGerundControl(predicate, subject, options = {}) {
    const gerunds = gerundsInPredicate(predicate);
    if (!gerunds.length) return true;
    if (options.idiom === "impersonal") return false;
    for (const gerund of gerunds) {
      if (gerund.subjectControl !== "matrix-subject") return false;
      if (gerund.controllerSubject && (!subject || !sameSyntacticSubject(gerund.controllerSubject, subject))) return false;
      if (!subject && !["generic", "imperative"].includes(options.idiom) && options.mood !== "imperative") return false;
    }
    return true;
  }

  function mkCl(subject, predicate, options = {}) {
    if (subject !== null && !["NP", "SC"].includes(subject?.category)) return null;
    if (!["VP", "ConjVP", "Comp"].includes(predicate?.category)) return null;
    if (predicate.category === "ConjVP" && !subject) return null;
    if (predicate.category === "VP" && !subject && predicate.mood !== "imperative") return null;
    const features = mergeFeatures(
      predicate?.features,
      options.features,
      { polarity: options.polarity, tense: options.tense, mood: options.mood },
      subject?.agreement
    );
    if (!features || !validateGerundControl(predicate, subject, { idiom: options.idiom, mood: features.mood })) return null;
    return node("Cl", {
      subject,
      predicate,
      features,
      punctuation: options.punctuation || "."
    });
  }

  function mkS(clause) {
    return clause?.category === "Cl" ? node("S", { clause }) : null;
  }

  async function realizeNP(np, grammaticalCase = null) {
    if (np?.category !== "NP") return null;
    const targetCase = validCase(grammaticalCase || np.grammaticalCase || "nominative");
    const finishNP = async value => {
      if (!value) return null;
      let result = value;
      if (np.selfEmphasis) {
        const self = selfAdjectiveForm(np.agreement, targetCase, np.animate);
        if (!self) return null;
        result = self + " " + result;
      }
      for (const predeterminer of np.predeterminers || []) {
        const number = np.agreement.number || "singular";
        const gender = number === "plural" ? "all" : np.agreement.gender || "masculine";
        const suppliedForm = predeterminer.forms?.[number]?.[gender]?.[targetCase]
          || predeterminer.forms?.[gender]?.[targetCase]
          || predeterminer.forms?.[number === "plural" ? "plural" : np.agreement.gender]?.[targetCase];
        const form = predeterminer.fixed ? predeterminer.lemma
          : suppliedForm && typeof suppliedForm === "object"
            ? suppliedForm[np.animate ? "animate" : "inanimate"]
            : suppliedForm
          || predeterminer.forms?.default
          || await root.morphologyEngine?.inflect?.(predeterminer.lemma, {
            partOfSpeech: "adjective", case: targetCase,
            number: np.agreement.number || "singular", gender: np.agreement.gender || "masculine"
          });
        if (!form) return null;
        result = form + " " + result;
      }
      for (const modifier of np.postModifiers || []) {
        const text = modifier.category === "PP" ? await realizePP(modifier)
          : modifier.category === "Participle" ? await root.syntaxGenerator?.realizeParticiple(modifier, np.agreement, targetCase)
          : modifier.category === "Adv" ? modifier.text : null;
        if (!text) return null;
        result += (modifier.extended ? ", " : " ") + text;
      }
      for (const relativeClause of np.relativeClauses || []) {
        const text = await root.syntaxGenerator?.realizeRelativeClause(relativeClause, { ...(np.agreement || {}), animacy: np.animate ? "animate" : "inanimate", case: targetCase });
        if (!text) return null;
        result += ", " + text;
      }
      return result;
    };
    if (np.countedBy) {
      const base = await realizeNP({ ...np, countedBy: null, grammaticalCase: "genitive", caseExplicit: false }, "genitive");
      const governed = base ? inflectPronounAfterPreposition(np, base, "genitive") : null;
      const count = await realizeDeterminer(np.countedBy, np.countedBy.agreement || {}, targetCase, false);
      return finishNP(governed && count != null ? [count, np.partitiveMarker || "из", governed].filter(Boolean).join(" ") : null);
    }
    if (np.detOnly) {
      return finishNP(await realizeDeterminer(np.detOnly, np.agreement, targetCase, np.animate));
    }
    if (np.properName) {
      const form = np.properName.forms?.[targetCase];
      const base = form || (targetCase === "nominative" ? np.properName.text : null);
      if (!base) return null;
      if (np.properName.adjectivePhrase) {
        const adjective = await root.syntaxGenerator?.realizeAP?.(np.properName.adjectivePhrase, np.agreement, targetCase);
        if (!adjective) return null;
        return finishNP(adjective + " " + base);
      }
      return finishNP(base);
    }
    if (np.lexicalForms) return finishNP(np.lexicalForms[targetCase] || null);
    if (typeof np.text === "string" && np.text.trim()) return finishNP(targetCase === "nominative" || (np.caseExplicit && np.grammaticalCase === targetCase) ? np.text.trim() : null);
    if (np.quantity) {
      const value = np.quantity.surface || String(np.quantity.value ?? "");
      const unit = np.unit.text || np.unit.lemma || "";
      return finishNP(value && unit ? value + " " + unit : null);
    }
    if(np.relativePronoun){
      const number=np.agreement?.number||"singular",gender=number==="plural"?"plural":np.agreement?.gender||"masculine",animate=Boolean(np.animate);
      const forms={
        masculine:{nominative:"который",genitive:"которого",dative:"которому",accusative:animate?"которого":"который",instrumental:"которым",prepositional:"котором"},
        feminine:{nominative:"которая",genitive:"которой",dative:"которой",accusative:"которую",instrumental:"которой",prepositional:"которой"},
        neuter:{nominative:"которое",genitive:"которого",dative:"которому",accusative:"которое",instrumental:"которым",prepositional:"котором"},
        plural:{nominative:"которые",genitive:"которых",dative:"которым",accusative:animate?"которых":"которые",instrumental:"которыми",prepositional:"которых"}
      };
      return finishNP(forms[gender]?.[targetCase]||null);
    }
    if (np.reflexivePronoun) {
      return finishNP(({ nominative: "себя", genitive: "себя", dative: "себе", accusative: "себя", instrumental: "собой", prepositional: "себе" })[targetCase] || null);
    }
    if (np.pronoun) {
      return finishNP(PERSONAL_PRONOUNS[np.pronoun.lemma]?.forms[targetCase] || null);
    }
    if (np.members) {
      const members = [];
      for (const member of np.members) {
        const inflectable = member.cn || member.parts || member.members;
        const phrase = await realizeNP(inflectable ? mkNP(member, { grammaticalCase: targetCase }) : member, targetCase);
        if (!phrase) return null;
        members.push(phrase);
      }
      return finishNP(formatCoordination(members, np.conjunction));
    }
    if (np.cn?.members) {
      const members=[];
      for(const member of np.cn.members){const phrase=await realizeNP(mkNP(member,{grammaticalCase:targetCase}),targetCase);if(!phrase)return null;members.push(phrase);}
      return finishNP(formatCoordination(members,np.cn.conjunction||"и"));
    }
    if (np.collectiveQuantifier && np.cn) {
      const collective = await root.morphologyEngine?.inflect?.(np.collectiveQuantifier.lemma, {
        partOfSpeech: "noun", case: targetCase, number: "singular", gender: "neuter"
      });
      const headAgreement = { person: 3, number: "plural", gender: np.cn.head?.gender || "masculine" };
      const headNP = node("NP", {
        ...np, collectiveQuantifier: null, cn: node("CN", { ...np.cn }),
        agreement: headAgreement, grammaticalCase: "genitive", caseExplicit: true,
        predeterminers: Object.freeze([]), postModifiers: Object.freeze([]),
        relativeClauses: Object.freeze([]), selfEmphasis: false
      });
      const head = await realizeNP(headNP, "genitive");
      return collective && head ? finishNP(collective + " " + head) : null;
    }
    if (np.cn?.determiner?.lemma === "много") {
      const number = np.cn.head?.numberRestriction === "singular" || np.cn.head?.countability === "mass" ? "singular" : "plural";
      const headAgreement = { person: 3, number, gender: np.cn.head?.gender || "masculine" };
      const headNP = node("NP", {
        ...np, cn: node("CN", { ...np.cn, determiner: null }),
        agreement: headAgreement, grammaticalCase: "genitive", caseExplicit: true,
        predeterminers: Object.freeze([]), postModifiers: Object.freeze([]),
        relativeClauses: Object.freeze([]), selfEmphasis: false
      });
      const head = await realizeNP(headNP, "genitive");
      return head ? finishNP("много " + head) : null;
    }
    if (np.cn?.numeral) {
      const phrase = await realizeNumeralCN(np.cn, np.agreement, targetCase, np.animate);
      if (!phrase) return null;
      if (np.cn.determiner?.quant) {
        const det = { ...np.cn.determiner, numeral: null };
        const quant = await realizeDeterminer(det, np.agreement, targetCase, np.animate);
        if (quant) return phrase.split(" ").length > 1
          ? phrase.replace(/^\S+/u, first => first + " " + quant) : quant + " " + phrase;
      }
      return phrase;
    }
    const morphology = root.morphologyEngine;
    if (typeof morphology?.realizePhrase !== "function") return null;
    let parts = [];
    if (np.cn) {
      const headIndex = np.cn.modifiers.length;
      parts = np.cn.modifiers.map(modifier => ({
        lemma: modifier.lemma,
        partOfSpeech: "adjective",
        agreeWith: headIndex,
        features: {
          case: targetCase,
          number: np.agreement.number,
          gender: np.agreement.gender,
          animate: np.animate
        }
      }));
      parts.push({
        lemma: np.cn.head.lemma,
        partOfSpeech: "noun",
        features: {
          case: targetCase,
          number: np.agreement.number,
          animate: np.animate
        }
      });
    } else if (np.parts) {
      let headIndex = np.parts.findIndex(part => part?.partOfSpeech === "noun");
      if (headIndex < 0) return null;
      parts = np.parts.map((part, index) => {
        const features = { ...(part.features || {}) };
        if (index === headIndex) {
          features.case = targetCase;
          features.number = np.agreement.number;
          features.animate = np.animate;
        } else if (part.partOfSpeech === "adjective") {
          features.case = targetCase;
          features.number = np.agreement.number;
          features.gender = np.agreement.gender;
        }
        return { ...part, features };
      });
    } else {
      return null;
    }
    for (const part of parts) {
      if (!["noun", "adjective"].includes(part.partOfSpeech)) continue;
      const features = {
        ...(part.features || {}),
        partOfSpeech: part.partOfSpeech
      };
      const form = await morphology.inflect?.(part.lemma, features);
      if (!form) return null;
    }
    let realized = String(await morphology.realizePhrase(parts) || "").trim();
    if (!realized) return null;
    if (np.cn?.determiner) {
      const determiner = await realizeDeterminer(np.cn.determiner, np.agreement, targetCase, np.animate);
      if (determiner == null) return null;
      if (determiner) realized = determiner + " " + realized;
    }
    for (const item of np.cn?.relationalComplements || []) {
      const complement = await realizeNP(item.phrase, item.frame.case);
      if (!complement) return null;
      realized += " " + [item.frame.preposition, complement].filter(Boolean).join(" ");
    }
    for (const modifier of np.cn?.postModifiers || []) {
      const text = modifier.category === "PP"
        ? await realizePP(modifier)
        : modifier.category === "Participle"
          ? await root.syntaxGenerator?.realizeParticiple(modifier, np.agreement, targetCase)
          : modifier.category === "Adv" ? modifier.text
            : await root.syntaxGenerator?.realizeAP(modifier, np.agreement, targetCase);
      if (!text) return null;
      realized += (modifier.extended ? ", " : " ") + text;
    }
    for (const apposition of np.cn?.appositions || []) {
      const text = await realizeNP(apposition, targetCase);
      if (!text) return null;
      realized += " " + text;
    }
    for (const sentence of np.cn?.sententialComplements || []) {
      const text = await root.syntaxGenerator?.realizeStructure?.(sentence, true);
      if (!text) return null;
      realized += ", " + text;
    }
    for (const relativeClause of np.cn?.relativeClauses || []) {
      const text = await root.syntaxGenerator?.realizeRelativeClause(relativeClause, { ...(np.agreement || {}), animacy: np.animate ? "animate" : "inanimate", case: targetCase });
      if (!text) return null;
      realized += ", " + text;
    }
    return finishNP(realized);
  }

  root.russianGrammar = Object.freeze({
    categories: Object.freeze([...CATEGORIES]),
    featureValues: Object.freeze(Object.fromEntries(Object.entries(FEATURE_VALUES).map(([key, values]) => [key, Object.freeze([...values])]))),
    normalizeFeatures,
    mergeFeatures,
    loadValencyLexicon,
    loadNounValencyLexicon,
    getVerb,
    getRelationalNoun,
    mkN, mkA, mkA2, mkPron, mkACard, mkPN, mkGN, mkSN, mkLN, mkGivenName, mkMaleSurname, mkFemaleSurname, mkPlSurname, mkFullName, mkUseLN, mkPlainLN, mkInLN, mkAdjLN, mkUsePN, mkUsePron, mkDet, mkDetCN, mkDetNP, mkDetCNNP, mkQuant, mkPredet, mkDetQuant, mkDetQuantOrd, mkIndefArt, mkDefArt, mkPossPron, mkPredetNP, mkNum, mkNumeralConstructor, mkNumSg, mkNumPl, mkNumCard, mkNumDigits, mkNumDecimal, mkNumNumeral, mkNumeral, mkMU, mkAdNum, mkOrdDigits, mkOrdNumeral, mkOrdSuperl, mkOrdNumeralSuperl, mkCard, mkOrd, mkNumCN, mkN2, mkN3, mkUseN2, mkUse2N3, mkUse3N3, mkCN, mkComplN2, mkComplN3, mkAdjCN, mkAdvCN, mkSentCN, mkApposCN, mkPossNP, mkPartNP, mkMassNP, mkAdvNP, mkExtAdvNP, mkPPartNP, mkRelNP, mkCountNP, mkAdjDAP, mkDetDAP, mkQuantityNP, mkModCN, mkParticiple, mkRP, mkRCl, mkRelCN, mkRelCl, mkRelVP, mkRelSlash, mkFunRP, mkUseRCl, mkNP, mkConjNP, mkConjRS, mkConjAdv, mkConjAdV, mkConjIAdv, mkConjCN, mkConjDet, mkPrep, mkPP, mkAdv, mkAdV,
    mkStructuralWord, mkUseA2, mkReflA2, mkComparA, mkUseComparA, mkCAdv, mkCAdvAP, mkAdjOrd, mkSentAP, mkAdA, mkAdAP, mkAdvAP, mkPositAdvAdj, mkPrepNP, mkComparAdvAdj, mkComparAdvAdjS, mkAdAdv, mkPositAdAAdj, mkSubj, mkSubjS, mkEmbedS, mkEmbedQS, mkEmbedVP, mkAdnCAdv, mkGerund, mkV, mkV2, mkV3, mkVV, mkModalVP, mkVS, mkVQ, mkVA, mkComplVV, mkComplVS, mkComplVQ, mkComplVA, mkV2V, mkV2S, mkV2Q, mkV2A, mkSlashV2a, mkSlash2V3, mkSlash3V3, mkSlashV2V, mkSlashV2S, mkSlashV2Q, mkSlashV2A, mkSlashVV, mkVPSlashPrep, mkComplSlash, mkSlashV2VNP, mkPassV2, mkReflVP, mkAdvVP, mkExtAdvVP, mkAdVVP, mkAdvVPSlash, mkAdVVPSlash, mkCompAdv, mkUseComp, mkUseCopula, mkVP, mkCoordinationBase, mkCoordinationCons, mkConjVP, mkConjS, mkConjRS, mkConjAdv, mkConjAdV, mkConjIAdv, mkConjNP, mkConjCN, mkConjDet, mkAP, mkComplA2, mkConjAP, mkComp, mkCl, mkS, mkImpVP, mkAdvImp, mkPredSCVP, mkUseCl, mkUseQCl, mkAdvS, mkExtAdvS, mkSSubjS, mkRelS, mkSlashVP, mkAdvSlash, mkSlashPrep, mkSlashVS, mkUseSlash, mkIP, realizeIP, mkIAdv, realizeIAdv, mkIQuant, mkIDet, mkIdetCN, mkIdetIP, mkAdvIP, mkPrepIP, mkAdvIAdv, mkCompIAdv, mkCompIP, mkQuestIComp, mkComplSlashIP, mkAdvQVP, mkAddAdvQVP, mkQuestQVP, mkQCl, mkQS, mkQuestCl, mkQuestVP, mkQuestIAdv, mkQuestSlash, mkAdvCl,
    validateGerundControl,
    resolveTemporalRelation, resolveConditionalType, resolveDiscourseRelation, resolveClauseRelation, interpretAdverbialClause,
    resolveComparisonRelation, resolveResultRelation,
    mkTense, mkAnteriority, mkTTAnt, mkPolarity, mkImpersCl, mkGenericCl, mkCleftNP, mkCleftAdv, mkExistNP, mkExistIP, mkExistNPAdv, mkExistIPAdv, mkProgrVP, mkImpPl1, mkImpP3, mkSelfAdvVP, mkSelfAdVVP, mkSelfNP,
    mkInterj, mkUttS, mkUttQS, mkUttImp, mkUttIP, mkUttIAdv, mkUttNP, mkUttAdv, mkUttVP, mkUttCN, mkUttCard, mkUttAP, mkUttInterj, mkNoPConj, mkPConjConj, mkNoVoc, mkVocNP, mkPhrUtt, mkTEmpty, mkTFullStop, mkTQuestMark, mkTExclMark,
    realizeNP, realizePP
  });
  window.dispatchEvent(new Event("knowcraft:russian-grammar-ready"));
})();