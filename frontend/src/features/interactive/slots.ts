/** 0–7 原正文或改参，8–15 是旧版已有的图。新版每条回答共用唯一的 16 号位置。 */
export const INLINE_SLOTS = 8;
export const ANSWER_SLOT = INLINE_SLOTS * 2;
export const FIRST_UNUSED = ANSWER_SLOT + 1;
