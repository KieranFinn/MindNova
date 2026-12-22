interface KeyLike {
  key: string;
  keyCode: number;
  shiftKey: boolean;
  isComposing: boolean;
}

/**
 * 用输入法选字时按下的 Enter 或 Esc 属于输入法，不属于我们。
 * Safari 会先结束选字再发按键，isComposing 已经是 false，只能靠 229 认出来。
 */
export const isComposingKey = (event: KeyLike) => event.isComposing || event.keyCode === 229;

/** Enter 发送，Shift + Enter 换行，选字时的 Enter 不算。 */
export const isSubmitKey = (event: KeyLike) =>
  event.key === 'Enter' && !event.shiftKey && !isComposingKey(event);
