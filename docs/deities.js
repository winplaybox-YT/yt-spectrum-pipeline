// Generated from src/ by npm run build:docs; do not edit.
const DEITIES = [
  { re: /\bhanuman|\bbajrang|\bbalaji|\bpavan ?putra|\banjani|हनुमान|बजरंग|बालाजी/i, en: "Lord Hanuman", hi: "\u091C\u092F \u0939\u0928\u0941\u092E\u093E\u0928", look: "Lord Hanuman with orange-red complexion, golden crown and gada (mace), muscular and serene, devotion in his eyes, saffron flag behind" },
  { re: /\bshani|शनि/i, en: "Shani Dev", hi: "\u091C\u092F \u0936\u0928\u093F \u0926\u0947\u0935", look: "Shani Dev, dark blue-black complexion, golden crown, holding a sword and bow, seated on a crow, calm powerful gaze, deep blue and gold palette" },
  { re: /\bmahadev|mahashiv|\bshiv|\bbhole|\bshankar|\bneelkanth|महादेव|शिव|भोले|शंकर/i, en: "Lord Shiva", hi: "\u0939\u0930 \u0939\u0930 \u092E\u0939\u093E\u0926\u0947\u0935", look: "Lord Shiva in meditation on Mount Kailash, blue skin, crescent moon and Ganga in his matted hair, trishul and damru, cobra around the neck, snowy peaks" },
  { re: /\bkhatu|\bshyam baba|श्याम बाबा|खाटू/i, en: "Khatu Shyam Ji", hi: "\u091C\u092F \u0936\u094D\u0930\u0940 \u0936\u094D\u092F\u093E\u092E", look: "Khatu Shyam Baba with a richly decorated shringar, flower garlands, peacock feathers and a glowing golden crown, temple lamps" },
  { re: /\bkrishna|\bkanha|\bkanhaiya|\bgovind|\bgopal|\bmurli|\bradhe|\bradha|कृष्ण|कान्हा|राधे|गोविंद/i, en: "Lord Krishna", hi: "\u0930\u093E\u0927\u0947 \u0930\u093E\u0927\u0947", look: "Lord Krishna playing the flute under a kadamba tree, blue skin, peacock feather crown, yellow pitambar, cows and Yamuna river at golden hour" },
  { re: /\bram\b|\braam|\bsiya ?ram|\braghu|राम|रघु/i, en: "Lord Rama", hi: "\u091C\u092F \u0936\u094D\u0930\u0940 \u0930\u093E\u092E", look: "Lord Rama with bow and arrow, blue-green complexion, golden crown, calm divine smile, saffron sky and Ayodhya temple behind" },
  { re: /\bganesh|\bganpati|\bvinayak|\bgajanan|गणेश|गणपति/i, en: "Lord Ganesha", hi: "\u0917\u0923\u092A\u0924\u093F \u092C\u092A\u094D\u092A\u093E \u092E\u094B\u0930\u092F\u093E", look: "Lord Ganesha seated on a lotus throne, elephant head, golden ornaments, modak in hand, mouse at his feet, marigold flowers" },
  { re: /\bdurga|\bambe|\bsherawali|\bjagdamba|\bnavratri|दुर्गा|अम्बे|शेरावाली/i, en: "Maa Durga", hi: "\u091C\u092F \u092E\u093E\u0924\u093E \u0926\u0940", look: "Maa Durga riding a lion, red saree, many arms holding divine weapons, golden crown, fierce yet compassionate, glowing red and gold" },
  { re: /\bkali\b|काली/i, en: "Maa Kali", hi: "\u091C\u092F \u092E\u093E\u0901 \u0915\u093E\u0932\u0940", look: "Maa Kali, dark blue skin, fierce eyes, flowing black hair, sword in hand, dramatic red and black sky" },
  { re: /\blakshmi|\blaxmi|लक्ष्मी/i, en: "Maa Lakshmi", hi: "\u091C\u092F \u092E\u093E\u0901 \u0932\u0915\u094D\u0937\u094D\u092E\u0940", look: "Maa Lakshmi standing on a pink lotus, red saree, gold coins flowing from her hand, elephants on both sides, soft golden light" },
  { re: /\bsaraswati|सरस्वती/i, en: "Maa Saraswati", hi: "\u091C\u092F \u092E\u093E\u0901 \u0938\u0930\u0938\u094D\u0935\u0924\u0940", look: "Maa Saraswati in a white saree playing the veena on a white lotus, swan beside her, soft pastel light" },
  { re: /\bsai\b|साईं/i, en: "Sai Baba", hi: "\u0950 \u0938\u093E\u0908\u0902 \u0930\u093E\u092E", look: "Shirdi Sai Baba seated, white robe and head cloth, gentle blessing hand, warm diya light" },
  { re: /\bvishnu|\bnarayan|विष्णु|नारायण/i, en: "Lord Vishnu", hi: "\u0950 \u0928\u092E\u094B \u0928\u093E\u0930\u093E\u092F\u0923", look: "Lord Vishnu resting on Sheshnag in the cosmic ocean, four arms with conch, chakra, mace and lotus, Lakshmi at his feet" },
  { re: /\bbhairav|भैरव/i, en: "Kaal Bhairav", hi: "\u091C\u092F \u0915\u093E\u0932 \u092D\u0948\u0930\u0935", look: "Kaal Bhairav with a trident and a dog beside him, dark smoky temple, fiery glow" }
];
function findDeity(text) {
  return DEITIES.find((d) => d.re.test(text));
}
function deityQueries(d) {
  const name = d.en.replace(/^(Lord|Maa) /, "");
  return [`${name} painting`, `${name} hindu deity`, `${name} ravi varma`, name];
}
export {
  DEITIES,
  deityQueries,
  findDeity
};
