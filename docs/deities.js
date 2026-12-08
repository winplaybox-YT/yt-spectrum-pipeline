// Generated from src/ by npm run build:docs; do not edit.
function kw(latin, devanagari) {
  return new RegExp([...latin.map((w) => `\\b(?:maha)?${w}`), ...devanagari].join("|"), "i");
}
const DEITIES = [
  { re: kw(["hanuman", "bajrang", "balaji", "pavan ?putra", "anjani"], ["\u0939\u0928\u0941\u092E\u093E\u0928", "\u092C\u091C\u0930\u0902\u0917", "\u092C\u093E\u0932\u093E\u091C\u0940"]), en: "Lord Hanuman", hi: "\u091C\u092F \u0939\u0928\u0941\u092E\u093E\u0928", look: "Lord Hanuman with orange-red complexion, golden crown and gada (mace), muscular and serene, devotion in his eyes, saffron flag behind" },
  { re: kw(["shani(?!var)"], ["\u0936\u0928\u093F(?!\u0935\u093E\u0930)"]), en: "Shani Dev", hi: "\u091C\u092F \u0936\u0928\u093F \u0926\u0947\u0935", look: "Shani Dev, dark blue-black complexion, golden crown, holding a sword and bow, seated on a crow, calm powerful gaze, deep blue and gold palette" },
  { re: kw(["mahadev", "shiv", "bhole", "shankar", "neelkanth"], ["\u092E\u0939\u093E\u0926\u0947\u0935", "\u0936\u093F\u0935", "\u092D\u094B\u0932\u0947", "\u0936\u0902\u0915\u0930"]), en: "Lord Shiva", hi: "\u0939\u0930 \u0939\u0930 \u092E\u0939\u093E\u0926\u0947\u0935", look: "Lord Shiva in meditation on Mount Kailash, blue skin, crescent moon and Ganga in his matted hair, trishul and damru, cobra around the neck, snowy peaks" },
  { re: kw(["khatu", "shyam baba"], ["\u0936\u094D\u092F\u093E\u092E \u092C\u093E\u092C\u093E", "\u0916\u093E\u091F\u0942"]), en: "Khatu Shyam Ji", hi: "\u091C\u092F \u0936\u094D\u0930\u0940 \u0936\u094D\u092F\u093E\u092E", look: "Khatu Shyam Baba with a richly decorated shringar, flower garlands, peacock feathers and a glowing golden crown, temple lamps" },
  { re: kw(["krishna", "kanha", "kanhaiya", "govind", "gopal", "murli", "radhe", "radha"], ["\u0915\u0943\u0937\u094D\u0923", "\u0915\u093E\u0928\u094D\u0939\u093E", "\u0930\u093E\u0927\u0947", "\u0917\u094B\u0935\u093F\u0902\u0926"]), en: "Lord Krishna", hi: "\u0930\u093E\u0927\u0947 \u0930\u093E\u0927\u0947", look: "Lord Krishna playing the flute under a kadamba tree, blue skin, peacock feather crown, yellow pitambar, cows and Yamuna river at golden hour" },
  { re: kw(["ram\\b", "raam", "siya ?ram", "raghu"], ["\u0930\u093E\u092E", "\u0930\u0918\u0941"]), en: "Lord Rama", hi: "\u091C\u092F \u0936\u094D\u0930\u0940 \u0930\u093E\u092E", look: "Lord Rama with bow and arrow, blue-green complexion, golden crown, calm divine smile, saffron sky and Ayodhya temple behind" },
  { re: kw(["ganesh", "ganpati", "vinayak", "gajanan"], ["\u0917\u0923\u0947\u0936", "\u0917\u0923\u092A\u0924\u093F"]), en: "Lord Ganesha", hi: "\u0917\u0923\u092A\u0924\u093F \u092C\u092A\u094D\u092A\u093E \u092E\u094B\u0930\u092F\u093E", look: "Lord Ganesha seated on a lotus throne, elephant head, golden ornaments, modak in hand, mouse at his feet, marigold flowers" },
  { re: kw(["durga", "ambe", "sherawali", "jagdamba", "navratri"], ["\u0926\u0941\u0930\u094D\u0917\u093E", "\u0905\u092E\u094D\u092C\u0947", "\u0936\u0947\u0930\u093E\u0935\u093E\u0932\u0940"]), en: "Maa Durga", hi: "\u091C\u092F \u092E\u093E\u0924\u093E \u0926\u0940", look: "Maa Durga riding a lion, red saree, many arms holding divine weapons, golden crown, fierce yet compassionate, glowing red and gold" },
  { re: kw(["kali\\b"], ["\u0915\u093E\u0932\u0940"]), en: "Maa Kali", hi: "\u091C\u092F \u092E\u093E\u0901 \u0915\u093E\u0932\u0940", look: "Maa Kali, dark blue skin, fierce eyes, flowing black hair, sword in hand, dramatic red and black sky" },
  { re: kw(["lakshmi", "laxmi"], ["\u0932\u0915\u094D\u0937\u094D\u092E\u0940"]), en: "Maa Lakshmi", hi: "\u091C\u092F \u092E\u093E\u0901 \u0932\u0915\u094D\u0937\u094D\u092E\u0940", look: "Maa Lakshmi standing on a pink lotus, red saree, gold coins flowing from her hand, elephants on both sides, soft golden light" },
  { re: kw(["saraswati"], ["\u0938\u0930\u0938\u094D\u0935\u0924\u0940"]), en: "Maa Saraswati", hi: "\u091C\u092F \u092E\u093E\u0901 \u0938\u0930\u0938\u094D\u0935\u0924\u0940", look: "Maa Saraswati in a white saree playing the veena on a white lotus, swan beside her, soft pastel light" },
  { re: kw(["sai\\b"], ["\u0938\u093E\u0908\u0902"]), en: "Sai Baba", hi: "\u0950 \u0938\u093E\u0908\u0902 \u0930\u093E\u092E", look: "Shirdi Sai Baba seated, white robe and head cloth, gentle blessing hand, warm diya light" },
  { re: kw(["vishnu", "narayan"], ["\u0935\u093F\u0937\u094D\u0923\u0941", "\u0928\u093E\u0930\u093E\u092F\u0923"]), en: "Lord Vishnu", hi: "\u0950 \u0928\u092E\u094B \u0928\u093E\u0930\u093E\u092F\u0923", look: "Lord Vishnu resting on Sheshnag in the cosmic ocean, four arms with conch, chakra, mace and lotus, Lakshmi at his feet" },
  { re: kw(["bhairav"], ["\u092D\u0948\u0930\u0935"]), en: "Kaal Bhairav", hi: "\u091C\u092F \u0915\u093E\u0932 \u092D\u0948\u0930\u0935", look: "Kaal Bhairav with a trident and a dog beside him, dark smoky temple, fiery glow" }
];
function findDeity(text) {
  const words = text.replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2");
  return DEITIES.find((d) => d.re.test(words));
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
