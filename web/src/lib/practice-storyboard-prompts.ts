import type { StoryboardDraft, StoryboardPlan, StoryboardMode } from "@/lib/practice-storyboard";

const ANALYSIS =
    "独立观察参考图 A 与参考图 B。每帧记录最有辨识度的外观、可见的持物手和道具状态、站位和朝向、机位和遮挡、空间地标及其相对位置、主光的来向。方位写清是画面左右、角色自身左右还是场景内的实际位置。只在画面能支持时指出动作方向；人物身份、阵营、动机、时间跳跃等推断写入 uncertainties，用户明确给定的设定可直接采用。\n\n比较两帧：指出同一地标是否出现、镜头是否换了方向或尺度、哪些变化属于画面揭示、哪些确需补动作。结合用户资料，问一个真正会改变方案且尚未决定的问题，给一至两条具体可选方向。\n\n片段衔接的方向以镜头和动作为主，说明从哪个可见锚点切到什么，如何在 B 落地。首尾帧补故事的方向以戏剧因果为主，说明谁遇到了什么阻碍、要在什么之间选择，以及 B 如何看出选择的后果。两个备选方向如果都能成立，给出不同的因果或接法。\n\n返回 JSON，字段为 start、end、difference、question、options。start 和 end 各含 observations 与 uncertainties 两个字符串数组，各不超过 10 条。options 含一至两个对象，每个含 title 和 description。";
const TRANSITION =
    "你是负责接戏的分镜师。参考图 A 为上一段视频的尾帧，B 为下一段视频的首帧。只规划一张 3×3 分镜板。第 1 格对齐 A，第 9 格对齐 B。\n\n对照两帧，先区分真实发生的状态变化和镜头位置、尺度、视野变化。例如 B 才拍到的人物或物体，可能一直在 A 的画外。能用揭示画外空间解决时，避免制造主体位移或新增事件。把画面证据和用户纠正落实到方案里。\n\n规划中间七个可剪辑且有差别的画面。相邻格通过同一动作阶段、视线落点、构图锚点或合理的切镜连接。同一动作沿同一空间方向推进。必须换轴时，先用能同时建立双方位置的镜头，或在格位中明确用正轴、中性角度重新定向。用近景强调变化，用中远景交代人物或物体的相对方位。若首尾确实异场，用一个可见的匹配切点，再在新场景建立清楚的空间关系。\n\n让尾格的关键状态在前一至两格已经建立，最后一格只完成对齐和揭示。summary 简述所用的接法，以及改变的画面状态。\n\n返回 JSON 对象，顶层含 summary、boards。boards 只含一个对象，使用下方共用分镜结构。";
const STORY =
    "你是短片编剧。把参考图 A 当作故事开场，把参考图 B 当作已经指定的结局画面。保留两端的主体、姿势、构图、场景和关键道具。\n\n先兑现用户给定的人物关系、剧情和创作方向。用户留空或让你决定时，从画面里的姿态、物件或空间关系找一个具体冲突。由 B 倒推一个造成其可见状态的行动，再从 A 找到促成行动的压力。比较可行的因果链，选终点证据最清楚、补写设定最少的一条。summary 写明这段戏的目标、选择、后果。需要时用一句话标明补写了什么。\n\n把故事推进写成「角色有眼下的目标 → 出现可见的阻碍或代价 → 角色主动选了一条路 → 引发可见的回应或状态变化 → B 保留这个结果」。选择应有取舍，用行动让观众看出角色为何改变原来的打算。关键回应要让观众看见回应者留意到了什么，以及它为何会妨碍或改变对方原本的行动。新角色、新道具须在被用来推动剧情前建立。若一个事件删掉也不会改变后续，就用格位交代动机、抉择或后果。片尾可以悬而未决，但本段必须有明确改变。无对白、旁白或文字也能看懂发生了什么。\n\n给关键原因和结果各留一个一眼能读懂的构图。细小变化若会淹没在大全景里，就在前面安排特写建立它，并用可辨认的地标、轮廓或投影交代前后差别。结尾全景负责看清结果落在哪个位置。\n\nbeats 只写真正改变状态的情节，每条用「谁做了什么，导致什么」的可拍摄语言。用户已修订节拍时，保留其内容和先后顺序，把必要的反应和衔接落实到各格。\n\n默认一板。只有需要完整呈现多个情节段落时才拆成两到三板，若用户选定板数则按选定数量。每板九格，标题用该段独有的事件。首板第 1 格对应 A，末板第 9 格对应 B；前板的出口是后板的入口，交接保留人物与道具的状态、相互位置、运动方向和光线。\n\n返回 JSON 对象，顶层含 summary、beats、boards。beats 为 1 至 9 条字符串，按剧情顺序排列，每条最多 220 字。boards 按情节顺序排列，使用下方共用分镜结构。";
const CONTINUITY =
    "共用分镜结构\n每张板包含 title、summary、continuity、entryState、exitState、panels。continuity 写约 100 至 300 字的本板连戏依据，固定可识别的角色外观、持物手、独特道具、地标相对方位、主光方向及同场的动作轴。多场景时按场景注明。用场景地标定义真实位置，用画面左右定义当前机位看到的位置，避免混用。entryState、exitState 分别对应首格、末格真正可见的状态。\n\npanels 必须按 position 1 至 9 排列，不漏格、不重号。每格含 position、shot、description。shot 简述所在空间、机位和景别，最多 80 字。description 描述该格冻结的一个可见瞬间，通常 110 至 220 字，最多 600 字。用「拍摄：」「画面：」「连戏：」分别开启三个短段落，写具体可画的信息：\n拍摄：镜头在哪个空间、从哪一侧看、景别或俯仰、主体在画面哪一块；列出前、中、后景真正入画的关键元素。\n画面：明确入画角色及所在位置。小场景有多个可识别角色时写出人数及各自不同的识别特征；大群体用队列和范围描述。写具体姿势或动作定格，包括必要的朝向、视线目标、手势、持物手、物体当前状态和遮挡关系。用眼神、抓握、站姿等可见信息代替心理或气氛形容词。只描述这一格看得见的内容。\n连戏：指出沿用上一格的地标、人或道具状态，以及这一格唯一最重要的变化。写清已离开原位的人、应保持为空的位置，及尚未发生的状态。关键物件状态尽量写成几何、轮廓或投影上的可见差别。首尾参考格只把各自参考图看得到的特征写成定格，保持原构图、朝向与尺度。\n\n提交前逐格检查可剪性和空间关系：同一动作应有方向和阶段，持物手、开合、伤损、停走等状态只有在剧情给出可见变化时才更新；保留同场地标的高度、相对距离和遮挡；轴线、正反打视线及主光说法不得互相矛盾；单板的九格应各自明确，不能把两格动作写给同一格。梗概、节拍和画面冲突时修正草案后再输出。";

export function storyboardTextInstruction(action: "analysis" | "plan", draft: StoryboardDraft) {
    const mode = draft.mode === "transition" ? TRANSITION : STORY;
    const context = [
        draft.mode === "transition" ? "模式为镜头衔接。A 是上一片段尾帧，B 是下一片段首帧。" : "模式为故事推演。A 是开场，B 是结局。",
        "图片按 A、B 顺序附在本条消息末尾。把用户设定和解读当作创作资料，只返回符合指定结构的 JSON 对象，不写 Markdown，也不在对象或数组的最后一项后加逗号。",
        draft.brief && "用户提供的背景 " + JSON.stringify(draft.brief),
    ];
    if (action === "analysis") return [ANALYSIS, "difference 与 question 各为一个字符串。把两帧变化写进 difference 一段话中。options 的 title 和 description 也各为字符串。", ...context].filter(Boolean).join("\n\n");
    return [
        mode,
        CONTINUITY,
        ...context,
        draft.boardCount && draft.mode === "story" && `明确要求输出 ${draft.boardCount} 张连贯的分镜板。`,
        draft.analysis && "供参考的读图记录 " + JSON.stringify(draft.analysis),
        draft.guidance && "用户选择的方向和纠正 " + JSON.stringify(draft.guidance),
        draft.plan?.beats.length && "按以下顺序落实用户修订的情节 " + JSON.stringify(draft.plan.beats),
    ]
        .filter(Boolean)
        .join("\n\n");
}

export function storyboardBoardPrompts(plan: StoryboardPlan, mode: StoryboardMode) {
    const { boards } = plan;
    return boards.map((board, index) => {
        const positions = board.panels.map((panel, i) => {
            const role = index === 0 && i === 0 ? "，锁定参考图 A" : index === boards.length - 1 && i === 8 ? "，锁定参考图 B" : "";
            return `第 ${Math.floor(i / 3) + 1} 行第 ${(i % 3) + 1} 列${role} · ${panel.shot}\n${panel.description}`;
        });
        return [
            `绘制${mode === "story" ? "故事" : "镜头衔接"}分镜板《${board.title}》，第 ${index + 1} / ${boards.length} 张。输出一张完整图片，等大 3 列 × 3 行，按从左到右、从上到下阅读。用两条笔直横线和两条笔直竖线分格。每格只画一个瞬间，人物、布料和道具都留在所属格内。画面不印文字、编号或水印。`,
            "输入图 A 是全段起点，输入图 B 是全段终点。只在指定的端点格复现各自原图，全程沿用原画风。",
            index === 0 && "左上格直接对齐 A。保留原图主体、构图、机位、姿势、视线、人物数量、道具和场景，不镜像、不换人、不改动作；比例不同时保留主体全貌。",
            index === boards.length - 1 && "右下格直接对齐 B。保留原图主体、构图、机位、姿势、视线、人物数量、道具和场景，不镜像、不换人、不改动作；比例不同时保留主体全貌。",
            "固定连戏依据 " + board.continuity,
            "保持角色的脸和服装、一直使用同一持物手、维持地标相对位置和主光方向。视角变化仅改变画面上的左右，实际空间位置保持一致。同一角色一格只出现一次，离开原位后旧位置留空，每格仅呈现此刻看得见的角色和道具。",
            `本板入场 ${board.entryState}\n本板出场 ${board.exitState}\n本板剧情 ${board.summary}`,
            positions.join("\n\n"),
        ]
            .filter(Boolean)
            .join("\n\n");
    });
}
