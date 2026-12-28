"""
Master V2.5 Day-Night built-in catalogs:
- BUILTIN_OPENINGS: Zero-wait everyday/work/tech/investing role-play openings for instant evening speaking (C) & Busuu handoff.
- BUILTIN_CURATED_ARTICLES: Zero-wait daytime interesting reads (A) with pre-validated offline fallback day-packs.
"""
from __future__ import annotations

from typing import Any

BUILTIN_OPENINGS: list[dict[str, Any]] = [
    {
        "opening_id": "open_dentist_v1",
        "topic_key": "appointment_reschedule",
        "category": "life",
        "title_zh": "改牙医预约",
        "role_zh": "牙医前台",
        "scene_zh": "你打给牙医前台。周五突然要开会，得改预约。",
        "line": "I can help. What happened?",
        "keywords": ["牙医", "预约", "改约", "改期", "dentist", "appointment", "reschedule", "book"],
    },
    {
        "opening_id": "open_hotel_date_v1",
        "topic_key": "hotel_booking",
        "category": "life",
        "title_zh": "改酒店入住日期",
        "role_zh": "酒店前台",
        "scene_zh": "你订了周末酒店，行程临时推迟一天，打给前台改日期。",
        "line": "Front desk speaking. How can I help with your reservation?",
        "keywords": ["酒店", "订房", "入住", "退房", "hotel", "room", "reservation", "check in", "travel"],
    },
    {
        "opening_id": "open_meeting_shift_v1",
        "topic_key": "work_schedule",
        "category": "work",
        "title_zh": "调整团队例会",
        "role_zh": "同事",
        "scene_zh": "同事想把周四的同步会提前到明天上午，但你那会儿有冲突。",
        "line": "Hey, any chance we can move our sync to tomorrow morning?",
        "keywords": ["开会", "例会", "会议", "排期", "同事", "meeting", "schedule", "sync", "calendar", "work"],
    },
    {
        "opening_id": "open_laptop_repair_v1",
        "topic_key": "tech_repair",
        "category": "tech",
        "title_zh": "电脑送修沟通",
        "role_zh": "维修店店员",
        "scene_zh": "你的笔记本突然充不进电，明天还要用，你拿到店里问情况。",
        "line": "Hi there. What's going on with your laptop?",
        "keywords": ["电脑", "维修", "充电", "手机", "故障", "laptop", "repair", "charger", "broken", "tech"],
    },
    {
        "opening_id": "open_flight_delay_v1",
        "topic_key": "travel_disruption",
        "category": "life",
        "title_zh": "航班延误改签",
        "role_zh": "航司柜台",
        "scene_zh": "你的航班延误了两小时，可能会错过下一程转机，你去柜台问方案。",
        "line": "I see your flight is delayed. Are you connecting to another city?",
        "keywords": ["航班", "飞机", "延误", "改签", "机场", "flight", "delay", "airport", "ticket", "transfer"],
    },
    {
        "opening_id": "open_project_scope_v1",
        "topic_key": "work_tradeoff",
        "category": "work",
        "title_zh": "需求加急权衡",
        "role_zh": "产品经理",
        "scene_zh": "产品经理临时想在本周版本里多塞一个新功能，你需要跟他谈取舍。",
        "line": "Could we squeeze this extra feature into Friday's release?",
        "keywords": ["需求", "上线", "加班", "项目", "优先级", "feature", "deadline", "project", "release", "scope"],
    },
    {
        "opening_id": "open_subscription_cancel_v1",
        "topic_key": "subscription_cancel",
        "category": "finance",
        "title_zh": "取消续费扣款",
        "role_zh": "客服",
        "scene_zh": "一个很少用的会员刚自动扣了年费，你联系客服想取消并问能不能退。",
        "line": "Thanks for calling support. What can I look into for you today?",
        "keywords": ["会员", "续费", "退款", "取消", "扣款", "subscription", "cancel", "refund", "charge", "gym"],
    },
    {
        "opening_id": "open_delivery_missing_v1",
        "topic_key": "delivery_issue",
        "category": "life",
        "title_zh": "快递少发一件",
        "role_zh": "客服",
        "scene_zh": "网购的包裹显示已签收，打开却少了一件东西，你联系客服处理。",
        "line": "I pulled up your order. What seems to be missing?",
        "keywords": ["快递", "包裹", "少发", "退货", "网购", "delivery", "package", "order", "missing", "shipping"],
    },
    {
        "opening_id": "open_restaurant_bill_v1",
        "topic_key": "dining_service",
        "category": "life",
        "title_zh": "核对餐厅账单",
        "role_zh": "服务员",
        "scene_zh": "结账时你发现账单上多算了一道没上过的菜，叫来服务员核对。",
        "line": "Everything okay with the check?",
        "keywords": ["餐厅", "点餐", "账单", "买单", "菜", "restaurant", "bill", "check", "menu", "food", "order"],
    },
    {
        "opening_id": "open_invest_fee_v1",
        "topic_key": "finance_fee",
        "category": "finance",
        "title_zh": "咨询基金费用",
        "role_zh": "理财顾问",
        "scene_zh": "你准备把一笔闲钱转进指数基金，想弄清管理费和赎回限制。",
        "line": "Sure, I can walk you through that fund. What are you mainly looking for?",
        "keywords": ["基金", "投资", "理财", "股票", "费用", "invest", "fund", "etf", "fee", "stock", "bank"],
    },
]

GENERIC_BUSUU_OPENING: dict[str, Any] = {
    "opening_id": "open_busuu_generic_v1",
    "topic_key": "daily_conversation",
    "category": "life",
    "title_zh": "随手开口练",
    "role_zh": "对话伙伴",
    "scene_zh": "说说你刚学完的这个场景，发生了什么？",
    "line": "What happened on your end?",
    "keywords": [],
}

GENERIC_ARTICLE_OPENING: dict[str, Any] = {
    "opening_id": "open_article_generic_v1",
    "topic_key": "article_discussion",
    "category": "life",
    "title_zh": "聊刚才读的文章",
    "role_zh": "同事",
    "scene_zh": "就刚才读到的这件事，跟同事随便聊聊你的看法。",
    "line": "How would this change things for you?",
    "keywords": [],
}

_OPENINGS_BY_ID: dict[str, dict[str, Any]] = {
    item["opening_id"]: item
    for item in [*BUILTIN_OPENINGS, GENERIC_BUSUU_OPENING, GENERIC_ARTICLE_OPENING]
}


def get_builtin_opening(opening_id: str | None) -> dict[str, Any] | None:
    if not opening_id:
        return None
    return _OPENINGS_BY_ID.get(opening_id.strip())


def list_builtin_openings() -> list[dict[str, Any]]:
    return [dict(item) for item in BUILTIN_OPENINGS]


def match_builtin_opening_for_input(user_input: str) -> dict[str, Any]:
    low = (user_input or "").strip().lower()
    if not low:
        return BUILTIN_OPENINGS[0]
    best: dict[str, Any] | None = None
    best_score = 0
    for item in BUILTIN_OPENINGS:
        score = sum(1 for kw in item.get("keywords", []) if kw.lower() in low)
        if score > best_score:
            best_score = score
            best = item
    if best and best_score > 0:
        return best
    return GENERIC_BUSUU_OPENING


BUILTIN_CURATED_ARTICLES: list[dict[str, Any]] = [
    {
        "article_id": "curated_quiet_friday_v1",
        "topic_key": "work_quiet_time",
        "category": "work",
        "title_zh": "为什么有家公司把周五上午空出来？",
        "title_en": "Why One Company Cleared Friday Mornings",
        "source_label": "精选短文 · 职场效率",
        "est_minutes": 3,
        "text": (
            "The company has moved its weekly team meetings from Friday mornings to Thursday afternoons "
            "to give employees an uninterrupted block of time for focused work. "
            "Employees may still take urgent calls from clients, but internal check-ins are paused until noon. "
            "At first, several project leads worried that shifting the schedule would slow down quick decisions. "
            "After two months, most teams reported finishing complex tasks earlier because they no longer had to switch context every hour. "
            "Still, sales staff noted that coordinating with overseas partners can get tricky when Thursday afternoons fill up.\n\n"
            "One reason the rule worked better than expected was that managers had to put status updates in writing instead of calling quick syncs. "
            "Engineers and designers said reading a five-line summary at their own pace saved them from sitting through half-hour calls that barely touched their work. "
            "Whenever a genuine blocker came up, people simply sent a short voice note or walked over to a desk for three minutes instead of booking a calendar slot.\n\n"
            "Of course, the experiment did not fix every habit overnight. "
            "Some teams quietly started packing extra meetings into Tuesday and Wednesday, leaving those middle days exhausting. "
            "Leadership eventually added a soft cap on recurring check-ins and asked every organizer to cancel any meeting without a clear decision on the agenda. "
            "For most employees, protecting even one predictable morning each week changed how much control they felt over their workload."
        ),
        "default_day_pack": {
            "status": "ok",
            "writing": {
                "sid": "s1",
                "quote": "an uninterrupted block of time",
                "meaning_zh": "一整段不被打断的时间",
                "intent_zh": "你想留一整段时间写完一份报告，怎么跟同事说？",
            },
            "vocab": [
                {"sid": "s4", "word": "switch context", "ipa": "/swɪtʃ ˈkɑːntekst/", "simple_en": "Here it means stopping one task to jump into a completely different one, which breaks your focus.", "zh": "切换任务上下文"},
                {"sid": "s5", "word": "coordinating", "ipa": "/koʊˈɔːrdəneɪtɪŋ/", "simple_en": "Working together to match schedules and plans across different people.", "zh": "协调配合"},
                {"sid": "s8", "word": "blocker", "ipa": "/ˈblɑːkər/", "simple_en": "A problem that stops someone from moving forward with their work.", "zh": "卡住进度的障碍"},
                {"sid": "s11", "word": "recurring", "ipa": "/rɪˈkɜːrɪŋ/", "simple_en": "Happening again and again on a regular schedule, like every week.", "zh": "周期性重复的"},
                {"sid": "s12", "word": "predictable", "ipa": "/prɪˈdɪktəbl/", "simple_en": "Something you can count on because it happens the same way every time.", "zh": "可预期的"},
            ],
            "spoken": [
                {"role": "change", "text": "They moved their Friday morning meetings to Thursday afternoons.", "refs": ["s1"], "action": "moved"},
                {"role": "impact", "text": "Now people can focus on work, but they can still take urgent calls from clients.", "refs": ["s1", "s2"], "action": "focus"},
                {"role": "take", "text": "I'd use that time to catch up on paperwork.", "refs": []},
                {"role": "ask", "text": "What would you do with a quiet morning like that?", "refs": []},
            ],
            "frame": "I'd use that time to",
            "opening": {
                "refs": ["s1"],
                "scene_zh": "你负责排会。新同事想把例会改回周五上午，你得给他一个答复。",
                "line": "Can we move our team meeting back to Friday morning?",
            },
        },
    },
    {
        "article_id": "curated_fewer_choices_v1",
        "topic_key": "retail_fewer_choices",
        "category": "finance",
        "title_zh": "为什么商品更少的超市反而卖得更好？",
        "title_en": "Why Fewer Choices Often Sell Better",
        "source_label": "精选短文 · 商业与消费",
        "est_minutes": 3,
        "text": (
            "While a typical supermarket stocks around 30,000 products, some warehouse clubs keep their shelves under 4,000 items. "
            "By limiting selection to a few proven brands, buyers can negotiate lower prices and turn over inventory much faster. "
            "Shoppers rarely complain about missing twenty kinds of mustard when the quality feels reliable and the receipt stays lower. "
            "The trade-off is obvious: if you want one very specific flavor or a small single-serve pack, you may leave empty-handed. "
            "Even so, high renewal rates suggest most families value saving time over browsing endless aisles.\n\n"
            "Behind the scenes, carrying fewer products simplifies almost every link in the supply chain. "
            "Trucks unload full pallets straight onto the sales floor, staff spend less time restocking tiny boxes, and unsold items rarely pile up in the back room. "
            "Because each supplier gets massive order volume on a single product line, they are far more willing to trim margins and maintain strict quality checks.\n\n"
            "There is also a subtle psychological effect once shoppers step inside. "
            "Standing in front of forty nearly identical bottles of olive oil often triggers decision fatigue rather than delight. "
            "When a store pre-screens the options down to two solid choices, regular members stop second-guessing every item in their cart and actually feel more confident about what they bought."
        ),
        "default_day_pack": {
            "status": "ok",
            "writing": {
                "sid": "s4",
                "quote": "leave empty-handed",
                "meaning_zh": "空手而归",
                "intent_zh": "你跑去店里买某件东西却没买到，怎么跟朋友随口提起？",
            },
            "vocab": [
                {"sid": "s2", "word": "negotiate", "ipa": "/nəˈɡoʊʃieɪt/", "simple_en": "Talk back and forth with a seller to get a better price or deal.", "zh": "议价、谈判"},
                {"sid": "s2", "word": "turn over inventory", "ipa": "/tɜːrn ˈoʊvər ˈɪnvəntɔːri/", "simple_en": "Sell the goods on the shelves quickly and replace them with fresh stock.", "zh": "加速库存周转"},
                {"sid": "s4", "word": "trade-off", "ipa": "/ˈtreɪd ɔːf/", "simple_en": "Giving up one good thing so you can get another good thing.", "zh": "权衡取舍"},
                {"sid": "s8", "word": "trim margins", "ipa": "/trɪm ˈmɑːrdʒɪnz/", "simple_en": "Accept a slightly smaller profit on each item in exchange for huge order size.", "zh": "让出部分利润率"},
                {"sid": "s10", "word": "decision fatigue", "ipa": "/dɪˈsɪʒən fəˈtiːɡ/", "simple_en": "Feeling mentally tired after having to make too many small choices.", "zh": "决策疲劳"},
                {"sid": "s11", "word": "second-guessing", "ipa": "/ˌsekənd ˈɡesɪŋ/", "simple_en": "Doubting whether you made the right choice right after deciding.", "zh": "事后犹豫怀疑"},
            ],
            "spoken": [
                {"role": "change", "text": "Some warehouse stores cut their shelves down to under 4,000 items.", "refs": ["s1"], "action": "cut"},
                {"role": "impact", "text": "That keeps prices lower, though you might miss a specific flavor you want.", "refs": ["s2", "s4"], "action": "keeps"},
                {"role": "take", "text": "I'd rather spend less time comparing ten similar brands.", "refs": []},
                {"role": "ask", "text": "Do you prefer fewer choices, or do you like browsing more options?", "refs": []},
            ],
            "frame": "I'd rather spend less time",
            "opening": {
                "refs": ["s1", "s4"],
                "scene_zh": "周末你和朋友商量去大卖场还是去家门口普通超市采购。",
                "line": "Should we drive to the warehouse store, or just hit the local market?",
            },
        },
    },
    {
        "article_id": "curated_ai_code_speed_v1",
        "topic_key": "ai_coding_tradeoff",
        "category": "tech",
        "title_zh": "用 AI 写代码，为什么有时反而没变快？",
        "title_en": "When AI Coding Tools Feel Faster Than They Are",
        "source_label": "精选短文 · 科技效率",
        "est_minutes": 3,
        "text": (
            "A recent field study tracked experienced engineers working on large, familiar codebases with AI coding assistants. "
            "Before starting, developers expected the tools to cut their task time by roughly twenty percent. "
            "In practice, reviewing generated code, fixing subtle edge cases, and waiting for prompts often erased the early speed gain. "
            "The tools still shone on boilerplate setup and unfamiliar libraries where engineers previously spent hours searching docs. "
            "Researchers noted that the real bottleneck in mature projects is usually understanding old constraints, not typing lines faster.\n\n"
            "What surprised participants most was how fast the work felt even when the stopwatch told a different story. "
            "Watching a clean block of code appear in seconds gives an immediate sense of momentum, so developers rarely notice the ten extra minutes spent tracking down a quiet mismatch with an older API. "
            "Once they finished a task, many still believed they had moved faster until they compared their actual timestamps.\n\n"
            "Teams that got real mileage from the assistants tended to use them in narrower, more deliberate ways. "
            "Instead of handing over an entire feature with vague instructions, they asked for targeted unit tests, quick data-cleaning scripts, or a first draft of an unfamiliar config file. "
            "Used that way, the tool handled the tedious setup while the human stayed firmly in charge of architecture and trade-offs."
        ),
        "default_day_pack": {
            "status": "ok",
            "writing": {
                "sid": "s3",
                "quote": "erased the early speed gain",
                "meaning_zh": "抵消了前期省下的时间",
                "intent_zh": "你想跟同事说：某个看似省事的做法，最后因为返工把省下的时间全抵消了。",
            },
            "vocab": [
                {"sid": "s3", "word": "subtle edge cases", "ipa": "/ˈsʌtl edʒ ˈkeɪsɪz/", "simple_en": "Small, easy-to-miss special situations that can make code fail.", "zh": "隐蔽的边界情况"},
                {"sid": "s4", "word": "boilerplate", "ipa": "/ˈbɔɪlərpleɪt/", "simple_en": "Standard, repetitive starter code that you have to write the same way every time.", "zh": "样板代码"},
                {"sid": "s5", "word": "bottleneck", "ipa": "/ˈbɑːtəlnek/", "simple_en": "The single slowest step that holds back the whole project.", "zh": "瓶颈"},
                {"sid": "s7", "word": "momentum", "ipa": "/moʊˈmentəm/", "simple_en": "The feeling that your work is moving forward fast and smoothly.", "zh": "势头、推进感"},
                {"sid": "s9", "word": "deliberate", "ipa": "/dɪˈlɪbərət/", "simple_en": "Carefully planned on purpose, not random or rushed.", "zh": "有意识的、审慎的"},
                {"sid": "s11", "word": "tedious", "ipa": "/ˈtiːdiəs/", "simple_en": "Boring and slow because you have to do the same small steps over and over.", "zh": "繁琐枯燥的"},
            ],
            "spoken": [
                {"role": "change", "text": "Engineers tested AI tools on big projects they already knew well.", "refs": ["s1"], "action": "tested"},
                {"role": "impact", "text": "Checking mistakes took extra time, though the tools still helped with setup work.", "refs": ["s3", "s4"], "action": "took"},
                {"role": "take", "text": "I still find them handy when I need to learn a new library.", "refs": []},
                {"role": "ask", "text": "Where do AI tools actually save you time at work?", "refs": []},
            ],
            "frame": "I still find them handy when",
            "opening": {
                "refs": ["s3", "s4"],
                "scene_zh": "团队准备全员采购一款 AI 编程工具，老板问你这笔预算值不值得花。",
                "line": "Do you think buying AI coding seats for the whole team will speed up our release?",
            },
        },
    },
    {
        "article_id": "curated_subscription_creep_v1",
        "topic_key": "subscription_budget",
        "category": "finance",
        "title_zh": "那些每月十几美元的小订阅，怎么悄悄掏空钱包？",
        "title_en": "How Small Monthly Subscriptions Quietly Add Up",
        "source_label": "精选短文 · 个人理财",
        "est_minutes": 3,
        "text": (
            "Many households underestimate their monthly subscription spending by more than half. "
            "A ten-dollar streaming plan or a twelve-dollar cloud upgrade feels painless on its own, especially when billing happens automatically. "
            "Over a year, however, seven or eight forgotten apps can easily cost over a thousand dollars. "
            "Financial planners often suggest doing a quick ten-minute audit every quarter and pausing anything you have not opened in thirty days. "
            "You can always restart a service in two clicks if you actually miss it.\n\n"
            "Part of the trap is how smoothly modern apps turn one-time trials into ongoing habits. "
            "You sign up to watch one weekend series, export a single PDF, or test a fitness tracker for seven days, and by the time the reminder email slips into your promotions tab, the second billing cycle has already posted. "
            "Because each charge blends into a long credit card statement, nobody feels the sting the way they would handing over cash.\n\n"
            "A simple trick that works well is rotating services instead of keeping all of them active at once. "
            "Keep one video or reading app for a month, finish what you care about, cancel it right away, and switch to another the next month. "
            "That small bit of friction turns passive auto-renewals back into deliberate choices without making you feel deprived."
        ),
        "default_day_pack": {
            "status": "ok",
            "writing": {
                "sid": "s2",
                "quote": "feels painless on its own",
                "meaning_zh": "单看一笔觉得不痛不痒",
                "intent_zh": "你想跟朋友说：每天一杯咖啡单看没多少钱，攒一年就挺吓人。",
            },
            "vocab": [
                {"sid": "s1", "word": "underestimate", "ipa": "/ˌʌndərˈestɪmeɪt/", "simple_en": "Guess a number that is much smaller than the real amount.", "zh": "低估"},
                {"sid": "s4", "word": "audit", "ipa": "/ˈɔːdɪt/", "simple_en": "Here it means carefully checking your list of bills to spot waste.", "zh": "清查、盘点"},
                {"sid": "s8", "word": "blends into", "ipa": "/blendz ˈɪntuː/", "simple_en": "Hides inside a long list so you don't notice it standing out.", "zh": "混在其中不易察觉"},
                {"sid": "s9", "word": "rotating", "ipa": "/ˈroʊteɪtɪŋ/", "simple_en": "Taking turns using one service at a time instead of paying for all of them together.", "zh": "轮换使用"},
                {"sid": "s11", "word": "deprived", "ipa": "/dɪˈpraɪvd/", "simple_en": "Feeling like you are missing out on things you want or enjoy.", "zh": "被剥夺感、委屈"},
            ],
            "spoken": [
                {"role": "change", "text": "Most people forget how many small apps bill their card every month.", "refs": ["s1", "s2"], "action": "forget"},
                {"role": "impact", "text": "Those tiny charges can pass a thousand dollars a year unless you check them.", "refs": ["s3", "s4"], "action": "pass"},
                {"role": "take", "text": "I try to cancel anything I haven't opened in a month.", "refs": []},
                {"role": "ask", "text": "Which subscription would you cut first if you checked your bill tonight?", "refs": []},
            ],
            "frame": "I try to cancel anything",
            "opening": {
                "refs": ["s3", "s4"],
                "scene_zh": "朋友想拉你一起拼一个视频和云盘年费套餐，你犹豫要不要省这笔钱。",
                "line": "Want to split this yearly streaming bundle with me? It's only twelve bucks a month.",
            },
        },
    },
]


def get_curated_article(article_id: str | None) -> dict[str, Any] | None:
    if not article_id:
        return None
    for a in BUILTIN_CURATED_ARTICLES:
        if a["article_id"] == article_id:
            return a
    return None


def list_curated_articles() -> list[dict[str, Any]]:
    return [dict(a) for a in BUILTIN_CURATED_ARTICLES]
