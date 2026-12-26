(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};

  // Russian cardinal/ordinal numerals and numeral+noun phrase realization.
  // Grammar node creation and morphology remain owned by their existing subsystems.
  root.createRussianGrammarNumerals = function createRussianGrammarNumerals({ node, normalize }) {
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
        // Below one hundred, the tens are a cardinal prefix and the unit
        // supplies the ordinal head: сорок второй, двадцать первый.
        if(n<100){
          const tens=Math.floor(n/10)*10,unit=n%10;
          if(!tens||!unit)return null;
          const tail=renderRussianOrdinalParts(unit);
          return tail?{prefix:[renderRussianCardinal(tens),tail.prefix].filter(Boolean).join(" "),lemma:tail.lemma}:null;
        }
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
      function mkCoordinatePair(first, second, preposition = null) {
        if (first?.category !== "Card" || second?.category !== "Card"
          || first.kind !== "digits" || second.kind !== "digits"
          || !Number.isSafeInteger(Number(first.value)) || !Number.isSafeInteger(Number(second.value))) return null;
        return node("CoordinatePair", {
          x: Number(first.value), y: Number(second.value),
          members: Object.freeze([first, second]),
          valueType: "integer-coordinate-pair",
          preposition: preposition === "в" ? "в" : null
        });
      }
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

    return Object.freeze({
      numeralAgreement, renderRussianCardinal, renderRussianCardinalInflected,
      renderRussianOrdinalParts, mkNum, mkNumeralConstructor, mkNumCN, realizeNumeralCN,
      mkNumSg, mkNumPl, mkNumCard, mkACard, mkCard, mkNumDigits, mkNumDecimal, mkNumNumeral, mkNumeral, mkCoordinatePair, mkMU, mkAdNum, mkOrd, mkOrdDigits, mkOrdNumeral, mkOrdSuperl, mkOrdNumeralSuperl
    });
  };
})();
