import type { StoryboardDraft, StoryboardMode, StoryboardPlan } from "@/lib/practice-storyboard";

const ANALYSIS =
    "只观察实际上传的参考图。每帧挑出 2 到 4 条能看见的线索，例如人物的动作和朝向、手里的道具、场景地标、光从哪儿来。不要把人物身份、动机或画外发生的事当作事实。未上传的一帧，observations 和 uncertainties 都返回空数组。\n\n" +
    "说话像在陪学生看图。用简短、具体的提问写 uncertainties，每张图最多 2 个，每个问题单独成句。例如『他为什么一直望向海面？』或『远处的灯光，可能在提醒谁？』。避免写成一串『无法判断』。difference 用一小段话说出值得注意的画面变化；只有一张图时，指出可以抓住的线索，并说说另一端有哪些可能。\n\n" +
    "question 只问一个会改变后续画面的问题。给 1 至 2 个具体选项，让学生看得出选择会怎样改变动作或情节。镜头衔接侧重动作或切镜，故事推演侧重角色遇到的阻碍以及如何选择。返回 JSON 字段 start、end、difference、question、options。start 和 end 各含 observations 和 uncertainties 字符串数组，options 每项含 title 和 description。";

const TRANSITION =
    "你是负责接戏的分镜师。先区分真实发生的状态变化和机位、尺度、视野的变化。能用揭示画外空间解决时，避免凭空安排人物移位或新增事件。相邻格通过同一动作阶段、视线落点、构图锚点或合理的切镜连接；同一动作沿同一空间方向推进。换轴时先交代两方位置或用正轴镜头重新定向。若确实换了场景，用可见的匹配切点，再交代新场景的位置关系。在倒数一两格建立结尾的关键状态，最后一格完成对齐和揭示。";

const STORY =
    "你是短片编剧。从画面里可见的动作、道具或空间关系找出一个具体冲突。让角色有眼下的目标，遇到看得见的阻碍，做出有取舍的选择，并让后果能在结尾画面里看出来。已知结尾时，先从它反推造成这种状态的行动；已知开头时，从开场的线索推出后果。学生给定的设定优先。新角色或道具要先建立再使用。每格推进原因、选择或后果；不靠对白、旁白或文字也能读懂。细小但重要的变化，用特写先让观众看清。";

const PLAN =
    "只规划一张 3×3 分镜板。左上是开场，右下是结尾，中间七格按阅读顺序推进。只上传了一张时，用学生补充的设定和看得见的线索推理缺少的开场或结尾，把它写成可直接画出的镜头，并写入对应格位。上传的那一端保留人物、姿势、构图、机位、道具与场景。\n\n" +
    "全板固定人物外貌与服装、持物手、场景地标相对位置和主光方向。注明画面左右与人物自身左右。每格写清景别、机位、主体动作、道具状态、位置与光线，只描写当下可见的元素。\n\n" +
    "返回 JSON，顶层字段 summary、beats、boards。beats 用 2 至 5 句学生看得懂的话按顺序概括关键进展，每条只写一件事。boards 是 JSON 数组，用方括号包住唯一的分镜板对象。该对象含 title、summary、continuity、entryState、exitState、panels。panels 恰好九项，各含 position（1 到 9）、shot（景别和机位）、description（具体画面）。不要使用 Markdown。";

function describeReferences([start, end]: StoryboardDraft["assets"]) {
    if (start && end) return "按顺序上传了两张参考图，图 A 是开场，图 B 是结尾。";
    if (start) return "唯一上传的参考图是 A（开场）；结尾 B 没有上传图片。";
    return "唯一上传的参考图是 B（结尾）；开场 A 没有上传图片。";
}

export function storyboardTextInstruction(action: "analysis" | "plan", draft: StoryboardDraft) {
    const mode = draft.mode === "story" ? STORY : TRANSITION;
    const context = [describeReferences(draft.assets), draft.brief && "学生给出的背景或剧情 " + JSON.stringify(draft.brief)];
    if (action === "analysis") return [draft.mode === "story" ? "本次练习是故事推演。" : "本次练习是镜头衔接。", ANALYSIS, ...context].filter(Boolean).join("\n\n");
    return [mode, PLAN, ...context, draft.analysis && "读图记录 " + JSON.stringify(draft.analysis), draft.guidance && "学生选择的想法与补充 " + JSON.stringify(draft.guidance)].filter(Boolean).join("\n\n");
}

export function storyboardImagePrompt(plan: StoryboardPlan, mode: StoryboardMode, assets: StoryboardDraft["assets"]) {
    const [start, end] = assets;
    const [board] = plan.boards;
    const positions = board.panels.map((panel, i) => {
        const role = i === 0 && start ? "，锁定参考图 A" : i === 8 && end ? "，锁定参考图 B" : "";
        return `第 ${Math.floor(i / 3) + 1} 行第 ${(i % 3) + 1} 列${role} · ${panel.shot}\n${panel.description}`;
    });
    return [
        `绘制${mode === "story" ? "故事" : "镜头衔接"}分镜板《${board.title}》。输出一张完整图片，等大 3 列 × 3 行，按从左到右、从上到下阅读。用两条笔直横线和两条笔直竖线分格。每格只画一个瞬间，人物、布料和道具都留在所属格内。画面不印文字、编号或水印。`,
        describeReferences(assets),
        start ? "左上格对齐参考图 A，保留人物、构图、机位、姿势、视线、道具和场景。" : "左上格按分镜方案绘制推理出的开场，沿用参考图 B 的画风。",
        end ? "右下格对齐参考图 B，保留人物、构图、机位、姿势、视线、道具和场景。" : "右下格按分镜方案绘制推理出的结尾，沿用参考图 A 的画风。",
        "只在指定的端点格复现实际上传的原图。全程沿用参考图的画风。保持角色的脸和服装、沿用同一持物手、维持地标相对位置和主光方向。视角变化只改变画面左右。角色离开原位后旧位置留空，每格仅呈现此刻能看见的角色和道具。",
        `连续性依据 ${board.continuity}\n开场 ${board.entryState}\n结尾 ${board.exitState}\n剧情 ${board.summary}`,
        positions.join("\n\n"),
    ].join("\n\n");
}
