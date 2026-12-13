/** Deities of Hindu devotional songs: title keywords (Latin + Devanagari), English name, Hindi greeting and iconography. */
export interface Deity {
  re: RegExp;
  en: string;
  hi: string;
  look: string;
  /** Hindi name for description topics ("माँ लक्ष्मी"). */
  hiName: string;
  /** Weekday of the deity's worship: Hindi + how it is searched in Latin script. */
  day?: { hi: string; en: string };
  mantra: string;
  /** 4 short Hindi benefit labels. */
  benefits: string[];
}

/** Latin words match from a word start, after an optional "maha" ("Mahalakshmi"), so "Roshani" is not Shani; Shanivar is the weekday, not Shani Dev. */
function kw(latin: string[], devanagari: string[]): RegExp {
  return new RegExp([...latin.map((w) => `\\b(?:maha)?${w}`), ...devanagari].join("|"), "i");
}

export const DEITIES: Deity[] = [
  { re: kw(["hanuman", "bajrang", "balaji", "pavan ?putra", "anjani", "sankat ?mochan", "maruti"], ["हनुमान", "बजरंग", "बालाजी", "संकट ?मोचन"]), en: "Lord Hanuman", hi: "जय हनुमान", look: "Lord Hanuman with orange-red complexion, golden crown and gada (mace), muscular and serene, devotion in his eyes, saffron flag behind", hiName: "हनुमान जी", day: { hi: "मंगलवार", en: "mangalvar" }, mantra: "ॐ हं हनुमते नमः", benefits: ["संकट मुक्ति", "बल", "साहस", "भय नाश"] },
  { re: kw(["shani(?!var)"], ["शनि(?!वार)"]), en: "Shani Dev", hi: "जय शनि देव", look: "Shani Dev, dark blue-black complexion, golden crown, holding a sword and bow, seated on a crow, calm powerful gaze, deep blue and gold palette", hiName: "शनि देव", day: { hi: "शनिवार", en: "shanivar" }, mantra: "ॐ शं शनैश्चराय नमः", benefits: ["शनि दोष शांति", "न्याय", "धैर्य", "कष्ट मुक्ति"] },
  { re: kw(["mahadev", "mahakal", "shiv", "bhole", "shankar", "neelkanth", "rudra", "shambhu", "om namah"], ["महादेव", "महाकाल", "शिव", "भोले", "शंकर", "रुद्र", "शम्भु"]), en: "Lord Shiva", hi: "हर हर महादेव", look: "Lord Shiva (Mahakal) in divine majesty on Mount Kailash, blue skin, crescent moon and Ganga in his matted hair, trishul and damru, cobra around the neck, glowing third eye, snowy peaks", hiName: "महादेव", day: { hi: "सोमवार", en: "somvar" }, mantra: "ॐ नमः शिवाय", benefits: ["शांति", "शक्ति", "मोक्ष", "रक्षा"] },
  { re: kw(["khatu", "shyam baba", "khatu ?shyam"], ["श्याम बाबा", "खाटू"]), en: "Khatu Shyam Ji", hi: "जय श्री श्याम", look: "Khatu Shyam Baba with a richly decorated shringar, flower garlands, peacock feathers and a glowing golden crown, temple lamps", hiName: "खाटू श्याम जी", mantra: "जय श्री श्याम", benefits: ["मनोकामना", "कृपा", "विश्वास", "सुख"] },
  { re: kw(["krishna", "kanha", "kanhaiya", "govind", "gopal", "murli", "radhe", "radha", "banke bihari", "nandlal"], ["कृष्ण", "कान्हा", "राधे", "राधा", "गोविंद", "बांके बिहारी"]), en: "Lord Krishna", hi: "राधे राधे", look: "Lord Krishna playing the flute under a kadamba tree, blue skin, peacock feather crown, yellow pitambar, cows and Yamuna river at golden hour", hiName: "श्री कृष्ण", mantra: "ॐ नमो भगवते वासुदेवाय", benefits: ["प्रेम", "आनंद", "शांति", "भक्ति"] },
  { re: kw(["ram\\b", "raam", "siya ?ram", "sita ?ram", "raghu"], ["राम", "रघु", "सियाराम"]), en: "Lord Rama", hi: "जय श्री राम", look: "Lord Rama with bow and arrow, blue-green complexion, golden crown, calm divine smile, saffron sky and Ayodhya temple behind", hiName: "प्रभु श्री राम", mantra: "श्री राम जय राम जय जय राम", benefits: ["मर्यादा", "शांति", "विजय", "रक्षा"] },
  { re: kw(["ganesh", "ganpati", "vinayak", "gajanan"], ["गणेश", "गणपति", "विनायक"]), en: "Lord Ganesha", hi: "गणपति बप्पा मोरया", look: "Lord Ganesha seated on a lotus throne, elephant head, golden ornaments, modak in hand, mouse at his feet, marigold flowers", hiName: "गणपति बप्पा", day: { hi: "बुधवार", en: "budhvar" }, mantra: "ॐ गं गणपतये नमः", benefits: ["विघ्न नाश", "बुद्धि", "शुभ आरंभ", "समृद्धि"] },
  { re: kw(["durga", "ambe", "sherawali", "jagdamba", "navratri", "mata rani", "vaishno", "chamunda"], ["दुर्गा", "अम्बे", "शेरावाली", "माता रानी", "वैष्णो"]), en: "Maa Durga", hi: "जय माता दी", look: "Maa Durga riding a lion, red saree, many arms holding divine weapons, golden crown, fierce yet compassionate, glowing red and gold", hiName: "माँ दुर्गा", mantra: "ॐ दुं दुर्गायै नमः", benefits: ["शक्ति", "रक्षा", "विजय", "भय नाश"] },
  { re: kw(["kali\\b"], ["काली"]), en: "Maa Kali", hi: "जय माँ काली", look: "Maa Kali, dark blue skin, fierce eyes, flowing black hair, sword in hand, dramatic red and black sky", hiName: "माँ काली", mantra: "ॐ क्रीं कालिकायै नमः", benefits: ["रक्षा", "शक्ति", "भय नाश", "विजय"] },
  { re: kw(["lakshmi", "laxmi"], ["लक्ष्मी"]), en: "Maa Lakshmi", hi: "जय माँ लक्ष्मी", look: "Maa Lakshmi standing on a pink lotus, red saree, gold coins flowing from her hand, elephants on both sides, soft golden light", hiName: "माँ लक्ष्मी", day: { hi: "शुक्रवार", en: "shukravar" }, mantra: "ॐ श्रीं महालक्ष्म्यै नमः", benefits: ["धन प्राप्ति", "सुख समृद्धि", "सौभाग्य", "शांति"] },
  { re: kw(["saraswati"], ["सरस्वती"]), en: "Maa Saraswati", hi: "जय माँ सरस्वती", look: "Maa Saraswati in a white saree playing the veena on a white lotus, swan beside her, soft pastel light", hiName: "माँ सरस्वती", mantra: "ॐ ऐं सरस्वत्यै नमः", benefits: ["विद्या", "बुद्धि", "कला", "एकाग्रता"] },
  { re: kw(["gayatri"], ["गायत्री"]), en: "Maa Gayatri", hi: "जय माँ गायत्री", look: "Maa Gayatri seated on a pink lotus with radiant golden sun aura behind, red and gold silk saree, serene divine glow", hiName: "माँ गायत्री", mantra: "ॐ भूर्भुवः स्वः तत्सवितुर्वरेण्यं", benefits: ["बुद्धि", "तेज", "शांति", "आरोग्य"] },
  { re: kw(["sai\\b"], ["साईं"]), en: "Sai Baba", hi: "ॐ साईं राम", look: "Shirdi Sai Baba seated, white robe and head cloth, gentle blessing hand, warm diya light", hiName: "साईं बाबा", day: { hi: "गुरुवार", en: "guruvar" }, mantra: "ॐ साईं राम", benefits: ["श्रद्धा", "सबुरी", "शांति", "कृपा"] },
  { re: kw(["vishnu", "narayan"], ["विष्णु", "नारायण"]), en: "Lord Vishnu", hi: "ॐ नमो नारायण", look: "Lord Vishnu resting on Sheshnag in the cosmic ocean, four arms with conch, chakra, mace and lotus, Lakshmi at his feet", hiName: "श्री हरि विष्णु", day: { hi: "गुरुवार", en: "guruvar" }, mantra: "ॐ नमो नारायणाय", benefits: ["शांति", "समृद्धि", "रक्षा", "मोक्ष"] },
  { re: kw(["narasimha", "narsingh"], ["नरसिंह"]), en: "Lord Narasimha", hi: "जय नरसिंह", look: "Lord Narasimha with radiant golden lion face, fierce protective eyes, golden crown and divine aura, dramatic fiery temple glow", hiName: "भगवान नरसिंह", mantra: "ॐ उग्रं वीरं महाविष्णुं", benefits: ["रक्षा", "भय नाश", "शक्ति", "विजय"] },
  { re: kw(["kartikeya", "murugan", "subramanya"], ["कार्तिकेय", "मुरुगन"]), en: "Lord Kartikeya", hi: "जय कार्तिकेय", look: "Lord Kartikeya holding the golden Vel spear with peacock beside him, radiant divine aura, rich temple lighting", hiName: "भगवान कार्तिकेय", day: { hi: "मंगलवार", en: "mangalvar" }, mantra: "ॐ शरवणभवाय नमः", benefits: ["साहस", "विजय", "बुद्धि", "रक्षा"] },
  { re: kw(["bhairav"], ["भैरव"]), en: "Kaal Bhairav", hi: "जय काल भैरव", look: "Kaal Bhairav with a trident and a dog beside him, dark smoky temple, fiery glow", hiName: "काल भैरव", mantra: "ॐ काल भैरवाय नमः", benefits: ["रक्षा", "भय नाश", "शक्ति", "न्याय"] },
  { re: kw(["surya", "suraj", "aditya"], ["सूर्य", "सूरज", "आदित्य"]), en: "Lord Surya", hi: "ॐ सूर्याय नमः", look: "Surya Dev with a radiant sun halo and golden crown, raising a blessing hand and holding a lotus, riding a golden chariot pulled by seven white horses, sunrise sky", hiName: "सूर्य नारायण", day: { hi: "रविवार", en: "ravivar" }, mantra: "ॐ घृणिः सूर्याय नमः", benefits: ["आरोग्य", "ऊर्जा", "तेज", "सफलता"] },
];

export function findDeity(text: string): Deity | undefined {
  return DEITIES.find((d) => d.re.test(text));
}

/** Wikimedia Commons searches for a traditional depiction, most specific first. */
export function deityQueries(d: Deity): string[] {
  const name = d.en.replace(/^(Lord|Maa) /, "");
  return [`${name} painting`, `${name} hindu deity`, `${name} ravi varma`, name];
}
