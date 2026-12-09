import type { OutpaintingRatio } from "@/lib/practice-outpainting";
import { assertCapabilityConstraints } from "./capability-constraints";
import type { ImageTaskConfig } from "./image-task-store";

export function supportsPracticeMaskEdit(config: Pick<ImageTaskConfig, "apiFormat" | "model"> & { advancedConfig?: Partial<NonNullable<ImageTaskConfig["advancedConfig"]>> }) {
    const advanced = config.advancedConfig;
    return (
        config.apiFormat === "openai" &&
        (advanced?.protocol === "openai" || advanced?.protocol === "newapi") &&
        !advanced.globalAiOpcPreset &&
        !advanced.globalAiOpcPresets?.length &&
        advanced.supportsReferenceImage === true &&
        /^\/?(?:v1\/)?images\/edits\/?$/i.test(advanced.editPath || "") &&
        !/json|public|\burl\b|公网|链接|base64/i.test(advanced.referenceRule || "")
    );
}

export function supportsPracticeReferenceLocalEdit(config: Parameters<typeof supportsPracticeMaskEdit>[0] & Pick<ImageTaskConfig, "capabilityProfile">) {
    const advanced = config.advancedConfig;
    if (config.apiFormat !== "openai" || advanced?.protocol !== "custom" || advanced.supportsReferenceImage !== true || !advanced.createPath || !advanced.resultField) return false;
    if (advanced.globalAiOpcPreset || advanced.globalAiOpcPresets?.length || config.capabilityProfile?.supportsReferenceImage === false || config.capabilityProfile?.maxReferenceImages === 1) return false;
    const path = advanced.editPath || advanced.createPath;
    const template = advanced.editRequestTemplate || advanced.requestTemplate || "";
    if (/^minimax-h3-image(?:-highspeed)?$/i.test(config.model)) return /^\/?(?:v1\/)?images\/edits\/?$/i.test(path) && /\{\{\s*image_objects\s*\}\}/.test(template);
    return /^qwen-image-2\.1-(?:pro|turbo)$/i.test(config.model) && /^\/?(?:api\/v1\/)?services\/aigc\/multimodal-generation\/generation\/?$/i.test(path) && /\{\{\s*image_content\s*\}\}/.test(template);
}

export function supportsPracticeReferenceOutpainting(config: Parameters<typeof supportsPracticeReferenceLocalEdit>[0]) {
    const advanced = config.advancedConfig;
    return supportsPracticeReferenceLocalEdit(config) && /\{\{\s*size(?:_star)?\s*\}\}/.test(advanced?.editRequestTemplate || advanced?.requestTemplate || "");
}

export function supportsOutpaintingOutput(config: Parameters<typeof supportsPracticeMaskEdit>[0] & Pick<ImageTaskConfig, "capabilityProfile">, size: string | undefined, resolution: string, ratio: OutpaintingRatio = "free") {
    const guided = supportsPracticeReferenceOutpainting(config);
    if (!supportsPracticeMaskEdit(config) && !guided) return false;
    try {
        assertCapabilityConstraints(config.capabilityProfile, { capability: "image", referenceTypes: ["image"], referenceCount: guided ? 2 : 1, aspectRatio: ratio.includes(":") ? ratio : size, resolution });
        return true;
    } catch {
        return false;
    }
}
