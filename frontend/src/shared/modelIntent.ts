import { ApiError } from './api/core';

/** 当前窗口已呈现的配置版本。只有界面实际更新后才允许向新模板发起单击任务。 */
let displayed: number | undefined;

export function displayModelVersion(version: number | undefined) {
  displayed = version;
}

export function modelVersion() {
  if (displayed === undefined) throw new ApiError('还未读取模型设置，暂不发送。请稍等后重试', 409, 'profiles_changed');
  return displayed;
}
