type Listener = () => void;
export class Changes {
  private listeners = new Set<Listener>();
  subscribe = (fn: Listener) => {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  };
  protected changed() { for (const notify of this.listeners) notify(); }
}
