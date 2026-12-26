(() => {"use strict";const root=window.KnowcraftAssistant=window.KnowcraftAssistant||{};root.createRussianCoordination=function({node,mergeFeatures}){
    function mkConjNP(phrases, conjunction = "и") {
      phrases=coordinationMembers(phrases,"NP"); const spec=normalizeCoordinationConjunction(conjunction);
      if(!Array.isArray(phrases)||phrases.length<2||phrases.some(item=>item?.category!=="NP")||!validCoordination(spec)||phrases.some(item=>item.grammaticalCase!==phrases[0].grammaticalCase))return null;
      const person=Math.min(...phrases.map(item=>Number(item.agreement?.person||3))),disjunctive=spec.text==="или"||spec.kind==="either7or_DConj";
      const agreement=disjunctive?{...(phrases[phrases.length-1].agreement||{})}:mergeFeatures({person,number:"plural"},{gender:phrases.every(item=>item.agreement?.gender==="feminine")?"feminine":"masculine"});
      return node("NP",{members:Object.freeze(phrases.slice()),conjunction:spec,grammaticalCase:phrases[0].grammaticalCase,agreement,animate:phrases.every(item=>item.animate)});
    }

    function mkConjVP(phrases, conjunction = "и") {
      const spec=normalizeCoordinationConjunction(conjunction);
      if(!Array.isArray(phrases)||phrases.length<2
        ||phrases.some(item=>!["VP","ConjVP"].includes(item?.category))
        ||!validCoordination(spec))return null;
      const members=phrases.flatMap(item=>item.category==="ConjVP"?item.members||[]:[item]);
      if(members.length<2||members.some(item=>item?.category!=="VP"))return null;
      const featureKeys=["tense","mood","polarity","voice"];
      const features={...(members[0].features||{})};
      for(const member of members.slice(1)){
        for(const key of featureKeys){
          const expected=features[key],actual=member.features?.[key];
          if(expected&&actual&&expected!==actual)return null;
          if(!expected&&actual)features[key]=actual;
        }
      }
      return node("ConjVP",{members:Object.freeze(members),conjunction:spec,features:Object.freeze(features)});
    }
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

    function mkConjAP(phrases, conjunction = "и") {
      phrases=coordinationMembers(phrases,"AP"); const spec=normalizeCoordinationConjunction(conjunction);
      if(!Array.isArray(phrases)||phrases.length<2||phrases.some(item=>item?.category!=="AP")||!validCoordination(spec))return null;
      return node("AP",{members:Object.freeze(phrases.slice()),conjunction:spec});
    }
return Object.freeze({coordinationMembers,mkCoordinationBase,mkCoordinationCons,normalizeCoordinationConjunction,validCoordination,formatCoordination,mkConjNP,mkConjVP,mkConjS,mkConjRS,mkConjAdv,mkConjAdV,mkConjIAdv,mkConjCN,mkConjDet,mkConjAP});};})();
