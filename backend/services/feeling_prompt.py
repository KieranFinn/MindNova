"""读一句刚发出的话，判断说话人的心情。只给桌宠用，正文和结果都不保存。"""
from dataclasses import dataclass

from services.answer_context import shorten

# 小模型分不清提问和困惑，这一种由界面按字面判断，这里不设选项。
FEELINGS = {"平静": "calm", "开心": "glad", "感谢": "thanks", "自豪": "proud", "好奇": "curious", "着急": "rushed",
            "难过": "sad", "生气": "angry", "疲惫": "tired", "惊讶": "surprised"}
GUIDE = ("判断说话人此刻的心情，回答JSON。提问、没看懂、布置任务和谈论知识都选平静，哪怕话题里有情绪词。\n"
         "开心：高兴、好笑。感谢：道谢、夸奖对方。自豪：自己做成了。好奇：说自己感兴趣。着急：赶时间、紧张、求救。"
         "难过：受挫、自责、伤心。生气：不满、抱怨、责骂。疲惫：困、累。惊讶：没想到。\n强度1轻微，2明显，3强烈。\n"
         "例：什么是熵→平静；人为什么会伤心→平静；这步没看懂→平静；画个表格→平静；唉，又错了→难过2；我真笨→难过2；"
         "讲得真好→感谢2；怎么还是不对！→生气2；做出来了→自豪2")


@dataclass(frozen=True)
class FeelingPrompt:
    text: str

    def request(self, scale=1.0):
        return {"mode": "feeling", "system": GUIDE, "window": 4096,
                "user": "这句话：" + shorten(self.text, max(80, int(300 * scale)))}

    @staticmethod
    def read(data) -> dict:
        feeling = FEELINGS.get(data.get("心情"))
        level = data.get("强度", 1)
        return {"feeling": feeling, "level": level} if feeling and level in (1, 2, 3) else {}
