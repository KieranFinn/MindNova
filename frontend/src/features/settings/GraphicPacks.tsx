import { useEffect, useState } from 'react';
import { changeGraphicPack, errorText, getGraphicPacks, type GraphicCatalog } from '../../shared/api';

export function GraphicPacks() {
  const [catalog, setCatalog] = useState<GraphicCatalog>();
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [reload, refresh] = useState(0);
  useEffect(() => {
    const current = new AbortController();
    getGraphicPacks(current.signal).then(setCatalog).catch(e => {
      if (!current.signal.aborted) setError(errorText(e, '读取图形包失败。'));
    });
    return () => current.abort();
  }, [reload]);

  async function change(key: string, install: boolean) {
    if (busy) return;
    setError('');
    setBusy(key);
    try { setCatalog(await changeGraphicPack(key, install)); }
    catch (e) { setError(errorText(e, '图形包未能更新。')); }
    finally { setBusy(''); }
  }

  return <section className="graphic-packs" aria-label="可选图形包">
    <h3>图形库</h3>
    <p className="panel-description">基础绘图功能始终可用。添加后，生成三维图解时模型可以直接引用这些部件。移除不会改变已有图解。</p>
    {catalog && <p className="panel-description">{catalog.source
      ? '点击时从 ' + catalog.source + ' 下载，不发送对话。'
      : '本机离线包源 · 按需安装，无需联网。'} 已添加 {catalog.items.filter(x=>x.status==='installed').length} / {catalog.items.length}</p>}
    {!catalog && !error && <p role="status">正在读取图形包…</p>}
    {catalog?.items.map(item => {
      const installed = item.status === 'installed';
      const label = installed ? '移除' : item.status==='invalid' ? '重新安装' : catalog.source ? '下载' : '添加';
      return <div className="graphic-pack" key={item.id}>
        <div>
          <strong>{item.title}</strong><small>{item.count} 件 · {(item.bytes/1024).toFixed(1)} KB</small>
          <p>{item.description}</p>
          {item.status==='invalid' && <p role="status">文件损坏或版本过旧，已跳过。</p>}
        </div>
        <button type="button" className={'button '+(installed ? 'secondary' : 'primary')}
          aria-label={label+item.title} disabled={!!busy} onClick={()=>void change(item.id,!installed)}>
          {busy===item.id ? '处理中…' : label}
        </button>
      </div>;
    })}
    {error && <p role="alert">{error} {!catalog && <button className="text-button" type="button"
      onClick={()=>{ setError(''); refresh(value=>value+1); }}>重试</button>}</p>}
  </section>;
}
