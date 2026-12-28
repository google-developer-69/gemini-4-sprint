"""Fixed, human-written wording in English, Hindi and Telugu.

Safety-critical lines (verdict headlines, red flags, what to do) always come from here, never
from a model, so a model cannot soften "do not pay". The Hindi and Telugu strings should be read
through by a native speaker before a public demo.
"""

from __future__ import annotations

from datetime import date

LANGUAGES = {"en": "English", "hi": "हिन्दी", "te": "తెలుగు"}

HEADLINE = {
    "GO": {
        "en": "Looks genuine. Act before the deadline.",
        "hi": "यह असली लगता है। अंतिम तारीख से पहले कार्रवाई करें।",
        "te": "ఇది నిజమైనదిగా కనిపిస్తోంది. గడువు లోపు చర్య తీసుకోండి.",
    },
    "CHECK": {
        "en": "Check first. Do not pay yet.",
        "hi": "पहले जाँच करें। अभी भुगतान न करें।",
        "te": "ముందు నిర్ధారించుకోండి. ఇప్పుడే డబ్బు చెల్లించకండి.",
    },
    "STOP": {
        "en": "Likely a scam. Do not pay. Do not share any code.",
        "hi": "यह धोखाधड़ी लग रही है। पैसे न भेजें। कोई कोड साझा न करें।",
        "te": "ఇది మోసం కావచ్చు. డబ్బు పంపకండి. ఏ కోడ్ కూడా చెప్పకండి.",
    },
}

DOC_TYPE = {
    "electricity_bill": {"en": "electricity bill", "hi": "बिजली का बिल", "te": "కరెంటు బిల్లు"},
    "loan_notice": {"en": "loan notice", "hi": "क़र्ज़ का नोटिस", "te": "రుణ నోటీసు"},
    "bank_notice": {"en": "bank notice", "hi": "बैंक का नोटिस", "te": "బ్యాంకు నోటీసు"},
    "tax_notice": {"en": "tax notice", "hi": "टैक्स का नोटिस", "te": "పన్ను నోటీసు"},
    "medical_bill": {"en": "medical bill", "hi": "अस्पताल का बिल", "te": "ఆసుపత్రి బిల్లు"},
    "legal_notice": {"en": "legal notice", "hi": "क़ानूनी नोटिस", "te": "లీగల్ నోటీసు"},
    "other": {"en": "letter", "hi": "पत्र", "te": "లేఖ"},
}

SENTENCE = {
    "what": {
        "en": "This is a {doc_type} that says it is from {sender}.",
        "hi": "यह एक {doc_type} है, जो {sender} की ओर से होने का दावा करता है।",
        "te": "ఇది {sender} నుండి వచ్చినట్లు చెప్పుకుంటున్న {doc_type}.",
    },
    "what_unknown": {
        "en": "This is a {doc_type}. It does not clearly say who sent it.",
        "hi": "यह एक {doc_type} है। इसमें साफ़ नहीं लिखा कि इसे किसने भेजा है।",
        "te": "ఇది ఒక {doc_type}. దీన్ని ఎవరు పంపారో స్పష్టంగా రాయలేదు.",
    },
    "amount": {
        "en": "It asks for {amount}.",
        "hi": "इसमें {amount} माँगे गए हैं।",
        "te": "ఇది {amount} చెల్లించమని అడుగుతోంది.",
    },
    "deadline": {
        "en": "The deadline is {date}. {n} days left.",
        "hi": "अंतिम तारीख {date} है। {n} दिन बचे हैं।",
        "te": "చివరి తేదీ {date}. ఇంకా {n} రోజులు ఉన్నాయి.",
    },
    "deadline_today": {
        "en": "The deadline is today, {date}.",
        "hi": "अंतिम तारीख आज है, {date}।",
        "te": "చివరి తేదీ ఈ రోజే, {date}.",
    },
    "deadline_passed": {
        "en": "The deadline, {date}, has already passed.",
        "hi": "अंतिम तारीख {date} निकल चुकी है।",
        "te": "చివరి తేదీ {date} ఇప్పటికే దాటిపోయింది.",
    },
    "deadline_none": {
        "en": "No clear deadline is written.",
        "hi": "कोई साफ़ अंतिम तारीख नहीं लिखी है।",
        "te": "స్పష్టమైన చివరి తేదీ రాయలేదు.",
    },
    "offline_upload": {
        "en": "Offline mode cannot read a photo. Paste the letter's text, or run with a Gemini API key.",
        "hi": "ऑफ़लाइन मोड फ़ोटो नहीं पढ़ सकता। पत्र का पाठ चिपकाएँ, या Gemini API कुंजी के साथ चलाएँ।",
        "te": "ఆఫ్‌లైన్ మోడ్ ఫోటోను చదవలేదు. లేఖలోని పాఠాన్ని పేస్ట్ చేయండి, లేదా Gemini API కీతో నడపండి.",
    },
}

FLAG = {
    "secret_code": {
        "en": "It asks for an OTP, PIN, CVV or password. A real bank or office never asks for these.",
        "hi": "इसमें OTP, PIN, CVV या पासवर्ड माँगा गया है। असली बैंक या दफ़्तर ये कभी नहीं माँगते।",
        "te": "ఇది OTP, PIN, CVV లేదా పాస్‌వర్డ్ అడుగుతోంది. నిజమైన బ్యాంకు లేదా కార్యాలయం వీటిని ఎప్పుడూ అడగదు.",
    },
    "personal_payment": {
        "en": "It asks you to pay a personal UPI ID, wallet, gift card or crypto, not an official account.",
        "hi": "इसमें किसी निजी UPI आईडी, वॉलेट, गिफ़्ट कार्ड या क्रिप्टो में भुगतान करने को कहा गया है, आधिकारिक खाते में नहीं।",
        "te": "అధికారిక ఖాతాకు కాకుండా వ్యక్తిగత UPI ఐడీ, వాలెట్, గిఫ్ట్ కార్డ్ లేదా క్రిప్టోకు చెల్లించమని అడుగుతోంది.",
    },
    "remote_app": {
        "en": "It asks you to install an app to 'verify' your account.",
        "hi": "इसमें खाता 'वेरिफ़ाई' करने के लिए कोई ऐप इंस्टॉल करने को कहा गया है।",
        "te": "ఖాతాను 'వెరిఫై' చేయడానికి యాప్ ఇన్‌స్టాల్ చేయమని అడుగుతోంది.",
    },
    "free_email": {
        "en": "It claims to be official but uses a free email address.",
        "hi": "यह ख़ुद को आधिकारिक बताता है, पर मुफ़्त ईमेल पते का इस्तेमाल करता है।",
        "te": "అధికారికమని చెప్పుకుంటూ ఉచిత ఈమెయిల్ చిరునామా వాడుతోంది.",
    },
    "short_link": {
        "en": "It uses a shortened link that hides the real website.",
        "hi": "इसमें छोटा किया गया लिंक है, जो असली वेबसाइट छिपाता है।",
        "te": "అసలు వెబ్‌సైట్‌ను దాచే కుదించిన లింక్ ఇందులో ఉంది.",
    },
    "pressure": {
        "en": "It threatens arrest, blocking or legal action within hours.",
        "hi": "इसमें कुछ ही घंटों में गिरफ़्तारी, खाता बंद करने या क़ानूनी कार्रवाई की धमकी दी गई है।",
        "te": "కొన్ని గంటల్లోనే అరెస్టు, ఖాతా నిలిపివేత లేదా చట్టపరమైన చర్య అని బెదిరిస్తోంది.",
    },
    "total_mismatch": {
        "en": "The amounts do not add up to the total it demands.",
        "hi": "रक़मों का जोड़ माँगी गई कुल रक़म से मेल नहीं खाता।",
        "te": "మొత్తాలు కలిపితే అడిగిన మొత్తానికి సరిపోవడం లేదు.",
    },
    "deadline_passed": {
        "en": "The deadline has already passed.",
        "hi": "अंतिम तारीख निकल चुकी है।",
        "te": "చివరి తేదీ ఇప్పటికే దాటిపోయింది.",
    },
    "sender_unverified": {
        "en": "We could not confirm who sent this.",
        "hi": "हम यह पक्का नहीं कर पाए कि इसे किसने भेजा है।",
        "te": "దీన్ని ఎవరు పంపారో మేము నిర్ధారించలేకపోయాం.",
    },
    "sender_contradicted": {
        "en": "The sender's details do not match the real organisation.",
        "hi": "भेजने वाले की जानकारी असली संस्था से मेल नहीं खाती।",
        "te": "పంపిన వారి వివరాలు అసలు సంస్థతో సరిపోలడం లేదు.",
    },
    "second_opinion": {
        "en": "A second, slower check disagreed that this is safe.",
        "hi": "दूसरी, गहरी जाँच इसे सुरक्षित मानने से सहमत नहीं हुई।",
        "te": "రెండవ, లోతైన తనిఖీ ఇది సురక్షితమని అంగీకరించలేదు.",
    },
    "not_read": {
        "en": "The letter could not be read fully, so nothing here is confirmed.",
        "hi": "पत्र पूरी तरह पढ़ा नहीं जा सका, इसलिए यहाँ कुछ भी पक्का नहीं है।",
        "te": "లేఖను పూర్తిగా చదవలేకపోయాం, కాబట్టి ఇక్కడ ఏదీ నిర్ధారణ కాలేదు.",
    },
}

_OFFICIAL_NUMBER = {
    "en": "Call the organisation on the number printed on your passbook, card or its official website, not the number in this letter.",
    "hi": "संस्था को अपनी पासबुक, कार्ड या आधिकारिक वेबसाइट पर छपे नंबर पर फ़ोन करें, इस पत्र में दिए नंबर पर नहीं।",
    "te": "ఈ లేఖలోని నంబర్‌కు కాకుండా, మీ పాస్‌బుక్, కార్డు లేదా అధికారిక వెబ్‌సైట్‌లో ఉన్న నంబర్‌కు ఫోన్ చేయండి.",
}

# (icon, {language: text}) in order. Icons are drawn by card.py.
STEPS = {
    "STOP": [
        ("nopay", {
            "en": "Do not pay and do not reply.",
            "hi": "पैसे न भेजें और जवाब न दें।",
            "te": "డబ్బు పంపకండి, సమాధానం ఇవ్వకండి.",
        }),
        ("nosecret", {
            "en": "Do not share OTP, PIN or card details with anyone.",
            "hi": "OTP, PIN या कार्ड की जानकारी किसी को न बताएँ।",
            "te": "OTP, PIN లేదా కార్డు వివరాలు ఎవరికీ చెప్పకండి.",
        }),
        ("call", _OFFICIAL_NUMBER),
        ("report", {
            "en": "In India, report it: call 1930 or visit cybercrime.gov.in.",
            "hi": "भारत में इसकी शिकायत करें: 1930 पर फ़ोन करें या cybercrime.gov.in पर जाएँ।",
            "te": "భారతదేశంలో ఫిర్యాదు చేయండి: 1930కి ఫోన్ చేయండి లేదా cybercrime.gov.in చూడండి.",
        }),
    ],
    "CHECK": [
        ("nopay", {
            "en": "Do not pay yet.",
            "hi": "अभी भुगतान न करें।",
            "te": "ఇప్పుడే డబ్బు చెల్లించకండి.",
        }),
        ("call", _OFFICIAL_NUMBER),
        ("visit", {
            "en": "Take this letter to the branch or office and ask them to confirm it.",
            "hi": "यह पत्र शाखा या दफ़्तर ले जाएँ और उनसे पुष्टि करवाएँ।",
            "te": "ఈ లేఖను బ్రాంచ్ లేదా కార్యాలయానికి తీసుకెళ్లి నిర్ధారించమని అడగండి.",
        }),
        ("deadline", {
            "en": "If it is confirmed, act before the deadline.",
            "hi": "पुष्टि हो जाए, तो अंतिम तारीख से पहले कार्रवाई करें।",
            "te": "నిర్ధారణ అయితే, గడువు లోపు చర్య తీసుకోండి.",
        }),
    ],
    "GO": [
        ("deadline", {
            "en": "Act before the deadline.",
            "hi": "अंतिम तारीख से पहले कार्रवाई करें।",
            "te": "గడువు లోపు చర్య తీసుకోండి.",
        }),
        ("pay", {
            "en": "Pay only through the official counter, website or app.",
            "hi": "भुगतान केवल आधिकारिक काउंटर, वेबसाइट या ऐप से करें।",
            "te": "అధికారిక కౌంటర్, వెబ్‌సైట్ లేదా యాప్ ద్వారా మాత్రమే చెల్లించండి.",
        }),
        ("receipt", {
            "en": "Keep the receipt and this letter together.",
            "hi": "रसीद और यह पत्र साथ में सँभालकर रखें।",
            "te": "రసీదును, ఈ లేఖను కలిపి భద్రంగా ఉంచుకోండి.",
        }),
        ("ask", {
            "en": "If you cannot pay in full, ask the office about instalments in writing.",
            "hi": "अगर पूरी रक़म नहीं दे सकते, तो दफ़्तर से किस्तों के बारे में लिखित में पूछें।",
            "te": "మొత్తం ఒకేసారి చెల్లించలేకపోతే, వాయిదాల గురించి కార్యాలయాన్ని లిఖితపూర్వకంగా అడగండి.",
        }),
    ],
}

CARD_TITLE = {
    "GO": {"en": "Genuine: what to do", "hi": "असली: क्या करें", "te": "నిజమైనది: ఏం చేయాలి"},
    "CHECK": {"en": "Check first: what to do", "hi": "पहले जाँचें: क्या करें", "te": "ముందు నిర్ధారించండి: ఏం చేయాలి"},
    "STOP": {"en": "Scam warning: what to do", "hi": "धोखे की चेतावनी: क्या करें", "te": "మోసం హెచ్చరిక: ఏం చేయాలి"},
}

LANGUAGE_NAME_EN = {"en": "English", "hi": "Hindi", "te": "Telugu"}


def pick(table: dict[str, str], language: str) -> str:
    return table.get(language) or table["en"]


def money(amount: float, currency: str = "INR") -> str:
    symbol = "₹" if currency == "INR" else currency + " "
    return f"{symbol}{amount:,.0f}" if float(amount).is_integer() else f"{symbol}{amount:,.2f}"


def show_date(value: date) -> str:
    return f"{value.day} {value.strftime('%b %Y')}"
