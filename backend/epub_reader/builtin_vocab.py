from __future__ import annotations

import re
from functools import lru_cache
from typing import Any

# ARPAbet -> IPA mapping for reliable local American English IPA via cmudict
_ARPABET_TO_IPA: dict[str, str] = {
    "AA": "ɑ",
    "AE": "æ",
    "AH": "ʌ",
    "AH0": "ə",
    "AO": "ɔ",
    "AW": "aʊ",
    "AY": "aɪ",
    "B": "b",
    "CH": "tʃ",
    "D": "d",
    "DH": "ð",
    "EH": "ɛ",
    "ER": "ɜr",
    "ER0": "ər",
    "EY": "eɪ",
    "F": "f",
    "G": "ɡ",
    "HH": "h",
    "IH": "ɪ",
    "IY": "i",
    "JH": "dʒ",
    "K": "k",
    "L": "l",
    "M": "m",
    "N": "n",
    "NG": "ŋ",
    "OW": "oʊ",
    "OY": "ɔɪ",
    "P": "p",
    "R": "r",
    "S": "s",
    "SH": "ʃ",
    "T": "t",
    "TH": "θ",
    "UH": "ʊ",
    "UW": "u",
    "V": "v",
    "W": "w",
    "Y": "j",
    "Z": "z",
    "ZH": "ʒ",
}


@lru_cache(maxsize=1)
def _load_cmudict() -> dict[str, list[list[str]]]:
    try:
        import cmudict

        return cmudict.dict()
    except Exception:
        return {}


def lookup_ipa(word: str) -> str:
    """Return reliable American English IPA for a single English word using cmudict, or ''."""
    clean = re.sub(r"^[^A-Za-z']+|[^A-Za-z']+$", "", (word or "").strip()).lower()
    if not clean or " " in clean:
        return ""
    cdict = _load_cmudict()
    prons = cdict.get(clean)
    if not prons:
        return ""
    phones = prons[0]
    out: list[str] = []
    for p in phones:
        stress = ""
        base = p
        if p[-1:] in ("0", "1", "2"):
            stress_num = p[-1]
            base = p[:-1]
            if stress_num == "1":
                stress = "ˈ"
            elif stress_num == "2":
                stress = "ˌ"
            if p in _ARPABET_TO_IPA:
                sym = _ARPABET_TO_IPA[p]
            else:
                sym = _ARPABET_TO_IPA.get(base, base.lower())
        else:
            sym = _ARPABET_TO_IPA.get(base, base.lower())
        out.append(stress + sym)
    return "/" + "".join(out) + "/"


# Curated built-in B1-B2 learner glossary (instant offline lookup before calling GPT API)
BUILTIN_VOCAB: dict[str, dict[str, str]] = {
    "loneliness": {
        "ipa": "/ˈloʊnlinəs/",
        "english_def": "A sad feeling because you have no friends or company, or feel disconnected from others.",
        "chinese_meaning": "孤独；寂寞",
        "example_en": "Moving to a new city can bring a sudden sense of loneliness.",
        "example_zh": "搬到一座新城市可能会带来突如其来的孤独感。",
    },
    "isolation": {
        "ipa": "/ˌaɪsəˈleɪʃən/",
        "english_def": "The state of being separated from other people or groups.",
        "chinese_meaning": "孤立；隔绝",
        "example_en": "Working from home for months increased his feeling of social isolation.",
        "example_zh": "连续几个月居家办公加重了他的社交孤立感。",
    },
    "alienation": {
        "ipa": "/ˌeɪliəˈneɪʃən/",
        "english_def": "The feeling that you do not belong to a group or society around you.",
        "chinese_meaning": "疏离感；隔膜",
        "example_en": "Long hours online can sometimes deepen a sense of alienation.",
        "example_zh": "长时间泡在网上有时会加深疏离感。",
    },
    "epidemic": {
        "ipa": "/ˌɛpɪˈdɛmɪk/",
        "english_def": "A problem or illness that spreads quickly and affects many people at the same time.",
        "chinese_meaning": "流行病；迅速蔓延的问题",
        "example_en": "Doctors now describe chronic loneliness as a public health epidemic.",
        "example_zh": "医生们现在把长期孤独形容为一场公共卫生流行问题。",
    },
    "belonging": {
        "ipa": "/bɪˈlɔŋɪŋ/",
        "english_def": "A comfortable feeling of being accepted and included as part of a group.",
        "chinese_meaning": "归属感",
        "example_en": "Joining a local running club gave her a real sense of belonging.",
        "example_zh": "加入本地跑团给了她真正的归属感。",
    },
    "community": {
        "ipa": "/kəˈmjunəti/",
        "english_def": "A group of people living in the same area or sharing common interests and values.",
        "chinese_meaning": "社区；共同体；群体",
        "example_en": "Small neighborhood cafes often help build a stronger local community.",
        "example_zh": "社区小咖啡馆常常有助于建立更紧密的邻里共同体。",
    },
    "solitude": {
        "ipa": "/ˈsɑləˌtud/",
        "english_def": "The state of being alone, often in a peaceful and chosen way.",
        "chinese_meaning": "独处（常指平静、主动选择的独处）",
        "example_en": "She enjoys an hour of quiet solitude every morning before work.",
        "example_zh": "她喜欢每天上班前享受一小时安静的独处时光。",
    },
    "connection": {
        "ipa": "/kəˈnɛkʃən/",
        "english_def": "A close relationship or feeling of understanding between people.",
        "chinese_meaning": "联结；关系；联系",
        "example_en": "Short text messages rarely replace genuine face-to-face connection.",
        "example_zh": "简短的文字消息很难取代真正面对面的情感联结。",
    },
    "chronic": {
        "ipa": "/ˈkrɑnɪk/",
        "english_def": "Continuing for a long time and hard to solve or cure.",
        "chinese_meaning": "长期的；慢性的",
        "example_en": "Chronic stress can quietly affect both sleep and focus.",
        "example_zh": "长期压力会悄悄影响睡眠和专注力。",
    },
    "vulnerability": {
        "ipa": "/ˌvʌlnərəˈbɪləti/",
        "english_def": "Being open and willing to show your true feelings, even when it feels risky.",
        "chinese_meaning": "脆弱；坦诚示弱的能力",
        "example_en": "Deep friendships grow when both people allow a little vulnerability.",
        "example_zh": "当双方都愿意稍微坦诚示弱时，深厚的友谊才会生长。",
    },
    "empathy": {
        "ipa": "/ˈɛmpəθi/",
        "english_def": "The ability to understand and share how another person feels.",
        "chinese_meaning": "共情；同理心",
        "example_en": "Listening without interrupting is one of the simplest ways to show empathy.",
        "example_zh": "不打断地倾听是表达同理心最简单的方式之一。",
    },
    "individualism": {
        "ipa": "/ˌɪndəˈvɪdʒəwəˌlɪzəm/",
        "english_def": "A belief that personal freedom and independence matter more than the group.",
        "chinese_meaning": "个人主义",
        "example_en": "Strong individualism encourages independence but can weaken shared habits.",
        "example_zh": "强烈的个人主义鼓励独立，但也可能削弱群体共同习惯。",
    },
    "fragmentation": {
        "ipa": "/ˌfræɡmənˈteɪʃən/",
        "english_def": "The process of breaking something unified into smaller, separate parts.",
        "chinese_meaning": "碎片化；分裂",
        "example_en": "Busy schedules have caused the fragmentation of family dinners.",
        "example_zh": "忙碌的日程导致家庭聚餐变得支离破碎。",
    },
    "intimacy": {
        "ipa": "/ˈɪntəməsi/",
        "english_def": "A state of having a very close, trusting personal relationship.",
        "chinese_meaning": "亲密关系；亲近感",
        "example_en": "Emotional intimacy takes regular time and honest conversation.",
        "example_zh": "情感上的亲密需要持续投入时间和坦诚的交流。",
    },
    "suburban": {
        "ipa": "/səˈbɜrbən/",
        "english_def": "Related to residential areas outside the center of a city.",
        "chinese_meaning": "郊区的；城郊住宅区的",
        "example_en": "Long commutes are common in sprawling suburban neighborhoods.",
        "example_zh": "漫长的通勤在向外扩张的郊区社区很常见。",
    },
    "mobility": {
        "ipa": "/moʊˈbɪləti/",
        "english_def": "The ability to move easily from one place, job, or social level to another.",
        "chinese_meaning": "流动性；迁移能力",
        "example_en": "Higher job mobility means people move away from their hometowns more often.",
        "example_zh": "更高的职业流动性意味着人们更频繁地离开家乡。",
    },
    "ritual": {
        "ipa": "/ˈrɪtʃuəl/",
        "english_def": "A regular activity or habit done in the same way that gives life meaning.",
        "chinese_meaning": "仪式；固定习俗/习惯",
        "example_en": "Sunday dinner became a grounding weekly ritual for the whole family.",
        "example_zh": "周日晚餐成了全家人每周安定人心的固定仪式。",
    },
    "resilience": {
        "ipa": "/rɪˈzɪljəns/",
        "english_def": "The ability to recover quickly from difficulties or setbacks.",
        "chinese_meaning": "韧性；复原力",
        "example_en": "Close friendships build emotional resilience during hard years.",
        "example_zh": "亲密的友谊能在艰难岁月里建立心理韧性。",
    },
    "superficial": {
        "ipa": "/ˌsupərˈfɪʃəl/",
        "english_def": "Only on the surface; not deep, thorough, or truly meaningful.",
        "chinese_meaning": "肤浅的；表面的",
        "example_en": "Quick likes on social media often feel superficial compared to a phone call.",
        "example_zh": "和一通电话相比，社交媒体上的随手点赞常常显得很表面。",
    },
    "reciprocal": {
        "ipa": "/rɪˈsɪprəkəl/",
        "english_def": "Shared and returned equally between two people or groups.",
        "chinese_meaning": "互惠的；双向的",
        "example_en": "Healthy friendships are reciprocal rather than one-sided.",
        "example_zh": "健康的友谊是双向奔赴的，而不是单方面付出。",
    },
    "stigma": {
        "ipa": "/ˈstɪɡmə/",
        "english_def": "A strong feeling of shame or unfair disapproval attached to something.",
        "chinese_meaning": "污名；羞耻感",
        "example_en": "Many adults hesitate to admit they feel lonely because of social stigma.",
        "example_zh": "由于社会污名，很多成年人不好意思承认自己感到孤独。",
    },
    "anchor": {
        "ipa": "/ˈæŋkər/",
        "english_def": "Something or someone that keeps you stable, grounded, and secure.",
        "chinese_meaning": "支柱；精神寄托；锚",
        "example_en": "Weekly walks with an old friend served as an anchor in a chaotic year.",
        "example_zh": "在混乱的一年里，每周和老友散步成了他的精神支柱。",
    },
    "erode": {
        "ipa": "/ɪˈroʊd/",
        "english_def": "To slowly weaken or wear something away over time.",
        "chinese_meaning": "逐渐侵蚀；削弱",
        "example_en": "Constant distractions can quietly erode trust in a conversation.",
        "example_zh": "不断的分心会在不知不觉中削弱对话中的信任。",
    },
    "foster": {
        "ipa": "/ˈfɑstər/",
        "english_def": "To encourage a feeling, habit, or relationship to grow and develop.",
        "chinese_meaning": "培养；促进",
        "example_en": "Shared public spaces help foster casual conversations among neighbors.",
        "example_zh": "共享公共空间有助于促进邻里之间的日常交流。",
    },
    "profound": {
        "ipa": "/prəˈfaʊnd/",
        "english_def": "Very deep, strong, or having an important lasting effect.",
        "chinese_meaning": "深刻的；深远的",
        "example_en": "A few honest conversations can have a profound impact on how we feel.",
        "example_zh": "几次坦诚的交谈就能对我们的情绪产生深远影响。",
    },
    "ubiquitous": {
        "ipa": "/juˈbɪkwətəs/",
        "english_def": "Seeming to be everywhere at the same time.",
        "chinese_meaning": "无处不在的",
        "example_en": "Smartphones have become ubiquitous in coffee shops and subway cars.",
        "example_zh": "智能手机在咖啡馆和地铁车厢里已经无处不在。",
    },
    "paradox": {
        "ipa": "/ˈpærəˌdɑks/",
        "english_def": "A situation that seems strange or opposite to what you expect, yet is true.",
        "chinese_meaning": "悖论；矛盾现象",
        "example_en": "It is a modern paradox that we are more connected yet often feel more alone.",
        "example_zh": "这是一个现代悖论：我们联系得更紧密，却常常觉得更孤单。",
    },
    "compelling": {
        "ipa": "/kəmˈpɛlɪŋ/",
        "english_def": "Very convincing, interesting, and hard to ignore.",
        "chinese_meaning": "引人注目的；有说服力的",
        "example_en": "The author presents a compelling case for investing in local spaces.",
        "example_zh": "作者就投资本地公共空间提出了很有说服力的论点。",
    },
    "underlying": {
        "ipa": "/ˌʌndərˈlaɪɪŋ/",
        "english_def": "Existing beneath the surface as the real cause or basis of something.",
        "chinese_meaning": "潜在的；根本的；深层的",
        "example_en": "We need to understand the underlying causes rather than only treating symptoms.",
        "example_zh": "我们需要理解深层原因，而不仅仅是治标。",
    },
    "consequence": {
        "ipa": "/ˈkɑnsəkwəns/",
        "english_def": "A result or effect of an action or situation, often an unwanted one.",
        "chinese_meaning": "后果；结果",
        "example_en": "Losing everyday neighborhood spaces has an unintended social consequence.",
        "example_zh": "失去日常邻里空间会带来意想不到的社会后果。",
    },
    "phenomenon": {
        "ipa": "/fəˈnɑməˌnɑn/",
        "english_def": "An interesting or noticeable fact, trend, or event in society or nature.",
        "chinese_meaning": "现象",
        "example_en": "Remote work is not just a temporary trend but a lasting social phenomenon.",
        "example_zh": "远程办公不只是短期趋势，而是一种持久的社会现象。",
    },
    "threshold": {
        "ipa": "/ˈθrɛʃˌhoʊld/",
        "english_def": "The point or level at which something begins to happen or change.",
        "chinese_meaning": "门槛；临界点",
        "example_en": "Lowering the social threshold makes it easier for newcomers to join in.",
        "example_zh": "降低社交门槛能让新来的人更容易融入。",
    },
    "tangible": {
        "ipa": "/ˈtændʒəbəl/",
        "english_def": "Real, clear, and easy to see or feel rather than vague.",
        "chinese_meaning": "切实的；可感知的",
        "example_en": "Volunteering together creates tangible moments of mutual support.",
        "example_zh": "一起做志愿活动能创造切实的互助时刻。",
    },
    "subtle": {
        "ipa": "/ˈsʌtəl/",
        "english_def": "Small, quiet, and not immediately obvious, yet still important.",
        "chinese_meaning": "微妙的；不易察觉的",
        "example_en": "There is a subtle difference between enjoying being alone and feeling lonely.",
        "example_zh": "享受独处和感到孤独之间有着微妙的差别。",
    },
    "autonomous": {
        "ipa": "/ɔˈtɑnəməs/",
        "english_def": "Able to act and make decisions independently without outside control.",
        "chinese_meaning": "自主的；独立的",
        "example_en": "Modern life rewards autonomous individuals, sometimes at the cost of community.",
        "example_zh": "现代生活奖励高度自主的个体，但有时以牺牲共同体为代价。",
    },
    "nurture": {
        "ipa": "/ˈnɜrtʃər/",
        "english_def": "To care for and help a person, idea, or relationship grow steadily.",
        "chinese_meaning": "滋养；细心维系",
        "example_en": "Long-term friendships require small, consistent effort to nurture.",
        "example_zh": "长期友谊需要持续而细小的努力去维系。",
    },
    "disconnection": {
        "ipa": "/ˌdɪskəˈnɛkʃən/",
        "english_def": "The state of feeling cut off or separated from people or places.",
        "chinese_meaning": "脱节；断联；疏离",
        "example_en": "A fast-moving lifestyle can quietly create emotional disconnection.",
        "example_zh": "快节奏的生活方式会悄悄造成情感上的疏离。",
    },
    "reciprocity": {
        "ipa": "/ˌrɛsəˈprɑsəti/",
        "english_def": "The practice of exchanging help, kindness, or respect equally with others.",
        "chinese_meaning": "互惠；相互回馈",
        "example_en": "Trust grows out of everyday reciprocity between neighbors.",
        "example_zh": "信任生长于邻里之间日常的互相照应。",
    },
    "cohesion": {
        "ipa": "/koʊˈhiʒən/",
        "english_def": "The quality of sticking together smoothly as a united group.",
        "chinese_meaning": "凝聚力",
        "example_en": "Shared local events strengthen social cohesion across generations.",
        "example_zh": "共同参与的本地活动能增强跨代际的社会凝聚力。",
    },
    "anonymity": {
        "ipa": "/ˌænəˈnɪməti/",
        "english_def": "The state of not being known or recognized by name in a crowd.",
        "chinese_meaning": "匿名性；陌生人状态",
        "example_en": "Big cities offer freedom and anonymity, yet can leave newcomers feeling unseen.",
        "example_zh": "大城市提供自由和匿名感，但也可能让新来者觉得无人看见自己。",
    },
}


def _stem_candidates(word_key: str) -> list[str]:
    cands = [word_key]
    if word_key.endswith("ies") and len(word_key) > 4:
        cands.append(word_key[:-3] + "y")
    if word_key.endswith("es") and len(word_key) > 3:
        cands.append(word_key[:-2])
    if word_key.endswith("s") and len(word_key) > 3:
        cands.append(word_key[:-1])
    if word_key.endswith("ed") and len(word_key) > 4:
        cands.append(word_key[:-2])
        cands.append(word_key[:-1])
    if word_key.endswith("ing") and len(word_key) > 5:
        cands.append(word_key[:-3])
        cands.append(word_key[:-3] + "e")
    return cands


def lookup_builtin_vocab(word: str, sentence: str = "") -> dict[str, Any] | None:
    """
    Look up a word in the built-in B1-B2 glossary first (0 API cost).
    Returns a standardized explanation payload or None if not found.
    """
    clean = re.sub(r"^[^A-Za-z'-]+|[^A-Za-z'-]+$", "", (word or "").strip())
    key = clean.lower()
    if not key or " " in key:
        return None
    for cand in _stem_candidates(key):
        hit = BUILTIN_VOCAB.get(cand)
        if hit:
            ipa = lookup_ipa(clean) or hit.get("ipa") or lookup_ipa(cand)
            ctx = (
                f"在本句中，{clean} 表达「{hit['chinese_meaning']}」的意思（内置词表即时匹配；如需结合整句深层语境分析，可点击下方用 GPT 深度解析）。"
                if sentence
                else f"{clean} 常见含义为「{hit['chinese_meaning']}」。"
            )
            return {
                "target": clean,
                "lemma": cand,
                "ipa": ipa,
                "english_def": hit["english_def"],
                "chinese_meaning": hit["chinese_meaning"],
                "context_explanation": ctx,
                "example_en": hit["example_en"],
                "example_zh": hit["example_zh"],
                "source_type": "builtin",
            }
    return None
