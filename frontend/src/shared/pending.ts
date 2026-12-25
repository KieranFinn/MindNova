/**
 * 点下去界面就先变，后台慢慢存。还没存完的都登记在这里，后面的请求才不会跑到前头：
 * 刚画出来的分支马上就能提问，提问会自己等分支建好再发。
 */
interface Saving { touches: string[]; done: Promise<unknown> }

const saving = new Set<Saving>();
const creating = new Set<string>();

/** touches 是它牵涉到的编号；creates 是界面已经画出来、后台还没有的。 */
export function track<T>(work: Promise<T>, touches: string[], creates: string[] = []): Promise<T> {
  const entry: Saving = { touches: [...touches, ...creates], done: work.catch(() => undefined) };
  saving.add(entry);
  creates.forEach((id) => creating.add(id));
  void entry.done.then(() => {
    saving.delete(entry);
    creates.forEach((id) => creating.delete(id));
  });
  return work;
}

/** 后台还没有它，去读也是空的。 */
export const isCreating = (id: string): boolean => creating.has(id);

/** 这个请求提到的东西还在存，就等存完；没有就不耽误。存失败了也放行，由后台说明原因。 */
export function ready(request: string): Promise<unknown> | undefined {
  const waiting = [...saving].filter((entry) => entry.touches.some((id) => request.includes(id))).map((entry) => entry.done);
  return waiting.length ? Promise.all(waiting) : undefined;
}

/** 全部存完。读整份列表之前先等一下，免得读到旧的，把刚画出来的又抹掉。 */
export async function settled(): Promise<void> {
  while (saving.size) await Promise.all([...saving].map((entry) => entry.done));
}
