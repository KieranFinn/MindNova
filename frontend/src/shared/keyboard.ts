interface KeyLike {
  key: string;
  keyCode: number;
  shiftKey: boolean;
  altKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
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

/** 仅用于按钮。按住回车只切换或保存一次，逐步、缩放和方向键仍可长按。 */
export function singlePress(event: Pick<KeyboardEvent, 'key' | 'repeat' | 'preventDefault'>) {
  if (event.repeat && event.key === 'Enter') event.preventDefault();
}

/** 预设问题只接管单独的 Tab 和 Enter，保留 Shift+Tab 和 Shift+Enter。 */
export const isCompletionKey = (event: KeyLike) =>
  !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey
  && !isComposingKey(event) && (event.key === 'Tab' || event.key === 'Enter');
