export const WORK_AUTHOR_NAME_MAX_LENGTH = 80;
export type WorkPresentationIdentity = "official" | "example";

export const WORK_PRESENTATION_LABELS = { official: "官方发布", example: "模拟用户" } as const satisfies Record<WorkPresentationIdentity, string>;
export const WORK_PRESENTATION_OPTIONS = (["official", "example"] as const).map((value) => ({ value, label: WORK_PRESENTATION_LABELS[value] }));

export function simulatedWorkNicknameError(value: string) {
    const nickname = value.trim();
    if (!nickname) return "请填写昵称";
    if (nickname.length > WORK_AUTHOR_NAME_MAX_LENGTH) return `昵称不能超过 ${WORK_AUTHOR_NAME_MAX_LENGTH} 个字符`;
    return "";
}
