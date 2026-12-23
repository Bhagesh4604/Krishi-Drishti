"""Question specific guidance used when the chat providers are unavailable."""

import re

LANGUAGES = {
    "en": "English", "hi": "Hindi", "mr": "Marathi", "bn": "Bengali",
    "te": "Telugu", "ta": "Tamil", "pa": "Punjabi", "kn": "Kannada",
}

# Match the topic of the question before considering a crop recommendation.
# Generic words such as 'crop', 'plant' and 'what to' are deliberately excluded.
TOPICS = (
    ("carbon", r"\b(carbon|credit issuance|sequestration|carbon credit)\b|कार्बन|ಕ್ಯಾರ್ಬನ್|కార్బన్|கார்பன்|কার্বন|ਕਾਰਬਨ"),
    ("market", r"\b(mandi|apmc|market price|prices?|sell|selling|buyers?)\b|बाजार भाव|मंडी|कीमत|ಮಾರುಕಟ್ಟೆ|ಬೆಲೆ|ధర|விலை|দাম|ਮੰਡੀ"),
    ("irrigation", r"\b(irrigat\w*|watering|water needs?|drip|sprinkler|water schedule)\b|सिंचाई|पानी देना|पाणी|ನೀರಾವರಿ|ನೀರು|నీటిపారుదల|பாசனம்|সেচ|ਸਿੰਚਾਈ"),
    ("disease", r"\b(pests?|diseases?|yellow\w*|spots?|blight|fung\w*|insects?|aphids?|rust|wilt|spray)\b|रोग|कीट|पीले|कीड|रोगराई|ರೋಗ|ಕೀಟ|పురుగు|వ్యాధి|நோய்|பூச்சி|রোগ|ਕੀੜੇ"),
    ("fertilizer", r"\b(fertili[sz]\w*|npk|urea|dap|manure|nutrients?|compost)\b|खाद|उर्वरक|युरिया|ಗೊಬ್ಬರ|ఎరువు|உரம்|সার|ਖਾਦ"),
    ("rotation", r"\b(crop rotation|rotate crops?|rotating crops?)\b|फसल चक्र|पीक फेरपालट|ಬೆಳೆ ಪರಿವರ್ತನೆ"),
    ("yield", r"\b(yield|productivity|harvest output)\b|उपज|उत्पादन|ಇಳುವರಿ"),
    ("traceability", r"\b(traceability|supply chain|trace origin)\b|पता लगाने|मागोवा"),
    ("crop_choice", r"\b(?:which|what)\s+crops?\s+(?:(?:should|can|could|do)\s+(?:i|we)\s+)?(?:grow|sow|plant|choose|select|for\b|to\s+(?:grow|sow|plant))\b|\b(?:best|suitable|recommended)\s+crops?\b|\b(?:recommend|suggest|choose|select)\s+(?:a\s+|some\s+)?crops?\b|\b(?:crop selection|crop to grow|crop to sow)\b|कौन.सी फसल|कोणते पीक|ಯಾವ ಬೆಳೆ|ఏ పంట|எந்த பயிர்|কোন ফসল|ਕਿਹੜੀ ਫਸਲ"),
    ("soil", r"\b(soil|ph|salinity|saline)\b|मिट्टी|माती|ಮಣ್ಣು|నేల|மண்|মাটি|ਮਿੱਟੀ"),
    ("weather", r"\b(weather|forecast|rain\w*|temperature|humidity)\b|मौसम|बारिश|हवामान|ಹವಾಮಾನ|వాతావరణం|வானிலை|আবহাওয়া|ਮੌਸਮ"),
    ("scheme", r"\b(schemes?|subsid\w*|pm.?kisan|insurance|loan)\b|योजना|सब्सिडी|विमा|ಯೋಜನೆ|పథకం|திட்டம்|প্রকল্প|ਯੋਜਨਾ"),
)

GUIDANCE = {
    "carbon": "Carbon credits depend on the programme and independent verification. Keep dated practice records, plot boundaries and evidence. Ask your project coordinator about eligibility and the registry status.",
    "market": "I cannot confirm a current mandi price from this offline guidance. Open Live Market to check the crop, APMC, date and unit. Which crop and market are you comparing?",
    "irrigation": "Check moisture near the root zone and recent rainfall before watering. The schedule depends on crop stage, soil and irrigation method. What crop, growth stage and soil type do you have?",
    "disease": "Inspect both sides of affected leaves and note where symptoms occur. Take clear photos and use the crop scanner for screening. What crop is affected, and what symptoms or insects do you see? Confirm the cause with a local agronomist before treatment.",
    "fertilizer": "Use a recent soil test and the crop's growth stage to plan nutrients. Fertilizer amounts depend on local recommendations and soil fertility. Which crop, stage and soil test results do you have?",
    "rotation": "Crop rotation means growing different crops in sequence on the same field. It can help manage pests and improve soil conditions. Which crop did you grow last, and what is your next planting season?",
    "yield": "Yield is the amount harvested per unit of land. To investigate low yield, review planting dates, plant stand, water, nutrients and pest damage. Which crop and yield are you seeing?",
    "traceability": "Farm traceability links a crop lot to records such as its plot, harvest date and handling steps. Keep a unique lot ID and dated records as the crop moves through the supply chain. Which step do you need help with?",
    "soil": "A soil test can measure pH, organic carbon and available nutrients. Collect representative samples from the field following the lab's instructions. What soil issue or test result would you like to understand?",
    "weather": "I cannot provide a live forecast in offline guidance. Open Weather for the latest local forecast and check its timestamp. Which village or location do you need?",
    "scheme": "Eligibility for a scheme, loan or insurance depends on the programme and your details. Open the Schemes section to review the available information. Which programme are you asking about?",
    "crop_choice": "Crop choice depends on your district, sowing window, soil and water availability. What is your location, soil type and irrigation access? I can help compare suitable options with those details.",
}

# Short translations for the same guidance when a cloud model is unavailable.
LOCAL_GUIDANCE = {
    "hi": {
        "carbon": "कार्बन क्रेडिट के लिए कार्यक्रम के नियम और स्वतंत्र सत्यापन जरूरी हैं। खेत की सीमा और गतिविधियों का रिकॉर्ड रखें। पात्रता के लिए परियोजना समन्वयक से पूछें।",
        "market": "अभी लाइव मंडी भाव की पुष्टि नहीं हो सकती। Live Market में फसल, मंडी, तारीख और इकाई देखें। किस फसल और मंडी का भाव चाहिए?",
        "irrigation": "सिंचाई से पहले जड़ों के पास मिट्टी की नमी और हाल की बारिश देखें। फसल, उसकी अवस्था और मिट्टी का प्रकार बताएं।",
        "disease": "पत्तियों के दोनों तरफ लक्षण और कीट देखें। साफ फोटो लेकर स्कैन करें। कौन सी फसल है और क्या लक्षण हैं? उपचार से पहले स्थानीय कृषि विशेषज्ञ से पुष्टि करें।",
        "fertilizer": "खाद की मात्रा मिट्टी की जांच और फसल की अवस्था पर निर्भर है। फसल, अवस्था और मिट्टी की जांच का परिणाम बताएं।",
        "rotation": "फसल चक्र में एक खेत में बारी-बारी से अलग फसलें उगाई जाती हैं। इससे कीट प्रबंधन और मिट्टी को लाभ हो सकता है। पिछली फसल कौन सी थी?",
        "yield": "उपज प्रति क्षेत्रफल प्राप्त फसल की मात्रा है। कम उपज के लिए पानी, पोषण, बुवाई और कीटों की जांच करें। कौन सी फसल है?",
        "traceability": "ट्रेसबिलिटी फसल के लॉट को खेत, कटाई और परिवहन के रिकॉर्ड से जोड़ती है। किस चरण में मदद चाहिए?",
        "soil": "मिट्टी की जांच से pH, जैविक कार्बन और पोषक तत्वों का पता चलता है। मिट्टी की किस समस्या या जांच परिणाम को समझना है?",
        "weather": "अभी लाइव मौसम की पुष्टि नहीं हो सकती। Weather में अपने स्थान का ताजा पूर्वानुमान देखें। किस स्थान का मौसम चाहिए?",
        "scheme": "पात्रता योजना के नियमों और आपकी जानकारी पर निर्भर है। किस योजना या बीमा के बारे में पूछना है?",
        "crop_choice": "फसल का चुनाव जिले, बुवाई के समय, मिट्टी और पानी पर निर्भर है। अपना स्थान, मिट्टी का प्रकार और सिंचाई की सुविधा बताएं।",
    },
    "mr": {
        "carbon": "कार्बन क्रेडिटसाठी कार्यक्रमाचे नियम आणि स्वतंत्र पडताळणी आवश्यक आहे. शेताची सीमा आणि कामांची नोंद ठेवा. पात्रतेसाठी समन्वयकाला विचारा.",
        "market": "सध्या बाजारभावाची थेट खात्री करता येत नाही. Live Market मध्ये पीक, बाजार आणि तारीख पाहा. कोणत्या बाजाराचा भाव हवा?",
        "irrigation": "पाणी देण्यापूर्वी मुळांजवळची ओल आणि अलीकडचा पाऊस तपासा. पीक, अवस्था आणि मातीचा प्रकार सांगा.",
        "disease": "पानांच्या दोन्ही बाजू तपासा आणि स्पष्ट फोटो घ्या. कोणते पीक आणि कोणती लक्षणे आहेत? उपचारापूर्वी स्थानिक कृषी तज्ज्ञाकडून खात्री करा.",
        "fertilizer": "खताचे प्रमाण मातीची तपासणी आणि पिकाच्या अवस्थेवर अवलंबून आहे. पीक, अवस्था आणि माती परीक्षण सांगा.",
        "rotation": "पीक फेरपालट म्हणजे एकाच शेतात क्रमाने वेगवेगळी पिके घेणे. यामुळे कीड व्यवस्थापन आणि मातीला मदत होऊ शकते. मागील पीक कोणते होते?",
        "yield": "उत्पन्न म्हणजे क्षेत्रफळानुसार मिळालेल्या पिकाचे प्रमाण. कमी उत्पन्नासाठी पाणी, पोषण, पेरणी आणि कीड तपासा. कोणते पीक आहे?",
        "traceability": "ट्रेसबिलिटीमध्ये पिकाचा लॉट शेत, कापणी आणि वाहतुकीच्या नोंदींशी जोडला जातो. कोणत्या टप्प्यावर मदत हवी?",
        "soil": "मातीच्या तपासणीत pH, सेंद्रिय कार्बन आणि अन्नद्रव्ये तपासता येतात. कोणती समस्या किंवा निकाल समजून घ्यायचा आहे?",
        "weather": "सध्याचा अंदाज Weather मध्ये तपासा. कोणत्या गावाचा अंदाज हवा?",
        "scheme": "पात्रता योजनेच्या नियमांवर अवलंबून आहे. कोणत्या योजना किंवा विम्याबद्दल विचारायचे आहे?",
        "crop_choice": "पीक निवडताना जिल्हा, पेरणीचा काळ, माती आणि पाणी महत्त्वाचे आहेत. तुमचे ठिकाण, माती आणि सिंचनाची सोय सांगा.",
    },
}

UNAVAILABLE = {
    "en": "The AI service is unavailable and I cannot answer this question reliably right now. Please try again or include the crop, location and specific problem.",
    "hi": "AI सेवा अभी उपलब्ध नहीं है और इस प्रश्न का विश्वसनीय उत्तर देना संभव नहीं है। फिर कोशिश करें या फसल, स्थान और समस्या बताएं।",
    "mr": "AI सेवा सध्या उपलब्ध नाही आणि या प्रश्नाचे विश्वासार्ह उत्तर देता येत नाही. पुन्हा प्रयत्न करा किंवा पीक, ठिकाण आणि समस्या सांगा.",
    "bn": "AI সেবা এখন উপলব্ধ নেই। আবার চেষ্টা করুন বা ফসল, স্থান ও সমস্যাটি জানান।",
    "te": "AI సేవ ప్రస్తుతం అందుబాటులో లేదు. మళ్లీ ప్రయత్నించండి లేదా పంట, ప్రదేశం, సమస్యను తెలియజేయండి.",
    "ta": "AI சேவை தற்போது கிடைக்கவில்லை. மீண்டும் முயற்சிக்கவும் அல்லது பயிர், இடம், பிரச்சினையைத் தெரிவிக்கவும்.",
    "pa": "AI ਸੇਵਾ ਇਸ ਵੇਲੇ ਉਪਲਬਧ ਨਹੀਂ ਹੈ। ਦੁਬਾਰਾ ਕੋਸ਼ਿਸ਼ ਕਰੋ ਜਾਂ ਫਸਲ, ਥਾਂ ਅਤੇ ਸਮੱਸਿਆ ਦੱਸੋ।",
    "kn": "AI ಸೇವೆ ಈಗ ಲಭ್ಯವಿಲ್ಲ. ಮತ್ತೆ ಪ್ರಯತ್ನಿಸಿ ಅಥವಾ ಬೆಳೆ, ಸ್ಥಳ ಮತ್ತು ಸಮಸ್ಯೆಯನ್ನು ತಿಳಿಸಿ.",
}


def fallback_answer(message: str, language: str = "en") -> str:
    """Return limited guidance for the requested topic, or acknowledge unavailability."""
    language = language if language in LANGUAGES else "en"
    for topic, pattern in TOPICS:
        if re.search(pattern, message or "", re.IGNORECASE):
            if language == "en":
                return GUIDANCE[topic]
            return LOCAL_GUIDANCE.get(language, {}).get(topic, UNAVAILABLE[language])
    return UNAVAILABLE[language]
