/** 0–7 原正文或改参，8–15 是旧版已有的图。16 是回答主图，17–20 供同一组的不同视角使用。 */
export const INLINE_SLOTS = 8;
export const ANSWER_SLOT = INLINE_SLOTS * 2;
export const FIRST_UNUSED = ANSWER_SLOT + 5;
