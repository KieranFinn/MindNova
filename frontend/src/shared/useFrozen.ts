import { useState } from 'react';

/** 冻住的时候一直给冻住前的那份，放开再换成最新的。拿着东西拖的时候，列表不能在手底下变。 */
export function useFrozen<T>(value: T, frozen: boolean): T {
  const [kept, setKept] = useState(value);
  if (!frozen && kept !== value) setKept(value);
  return frozen ? kept : value;
}
