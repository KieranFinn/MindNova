/** 只有读到实际使用的模型后才允许发送，失败可直接重读。 */
export function ModelPending({ retry }: { retry?: () => void }) {
  return retry ? (
    <div className="inline-error" role="alert">
      <span>暂时读不到模型设置。</span>
      <button type="button" onClick={retry}>重新读取模型设置</button>
    </div>
  ) : <p className="muted" role="status">正在读取模型设置…</p>;
}
