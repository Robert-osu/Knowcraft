(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  root.createRussianGrammarStructural = ({
    node, mkPron, mkPrep, mkAdv, mkAdV, mkPredet, mkDet, mkQuant,
    mkIQuant, mkNumPl, mkV, mkVV, mkV2
  }) => {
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
    return Object.freeze({ mkStructuralWord });
  };
})();
